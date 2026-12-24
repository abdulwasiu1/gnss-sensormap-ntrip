using System;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Linq;
using System.Collections.Generic;
using System.Globalization;
using System.Threading;

namespace SensorMap {
  public class Profile {
    public string Host = "ksacors.geoportal.sa", Mount = "NEAREST_RTK_KSAGRF17_RTCM_3";
    public int Port = 2101, Repeat = 60, Gap = 3, Stall = 30, Offset = 18, Days = 7;
    public double Lat = 24.658, Lon = 46.678, Alt = 0;
    public bool Record, Events, Probes, Consent;
    public int TcpSeconds = 60, TableSeconds = 300, MissingSeconds = 60;
    public string Expected = "", User = "", Password = "";
    public void Validate() {
      if (String.IsNullOrWhiteSpace(Host) || Host.Length>253 ||
          !System.Text.RegularExpressions.Regex.IsMatch(Host,@"\A[a-zA-Z0-9.-]+\z") ||
          Uri.CheckHostName(Host)==UriHostNameType.Unknown || Port<1 || Port>65535)
        throw new Exception("Enter a valid caster hostname or IPv4 address and TCP port.");
      if (String.IsNullOrWhiteSpace(Mount) || Mount.Length>160 || Mount.Any(Char.IsControl) || Mount.Contains("/") || Mount=="." || Mount=="..")
        throw new Exception("Enter a mountpoint name without a slash.");
      if (!(Math.Abs(Lat)<=90 && Math.Abs(Lon)<=180 && Alt>=-1000 && Alt<=20000))
        throw new Exception("Check latitude, longitude and elevation.");
      if (Repeat<5 || Repeat>300 || Gap<2 || Gap>60 || Stall<Math.Max(15,Gap*4) || Stall>240 ||
          Days<1 || Days>365 || Offset<0 || Offset>60 || TcpSeconds<30 || TcpSeconds>86400 ||
          TableSeconds<60 || TableSeconds>86400 || MissingSeconds<5 || MissingSeconds>3600)
        throw new Exception("Check intervals. Stall must be at least 15 s and four times the warning interval.");
      if (User.Contains(":") || User.Any(Char.IsControl) || Password.Any(Char.IsControl) ||
          String.IsNullOrEmpty(User)!=String.IsNullOrEmpty(Password)) throw new Exception("Enter both login fields or leave both empty.");
      foreach (var type in ExpectedTypes()) if(type<1 || type>4095) throw new Exception("Expected message types must be between 1 and 4095.");
      if(!Consent) throw new Exception("Plain TCP requires confirmation in the Windows companion.");
    }
    public IEnumerable<int> ExpectedTypes() {
      return Expected.Split(new[]{',',' '},StringSplitOptions.RemoveEmptyEntries).Select(Int32.Parse).Distinct();
    }
  }

  public class Rejected : Exception {
    public Rejected(string reason):base(reason) {}
  }

  public static class Ntrip {
    public static readonly CultureInfo Inv = CultureInfo.InvariantCulture;
    public static long Now {get {return DateTimeOffset.UtcNow.ToUnixTimeSeconds();}}
    public static string Stamp(long t) {return DateTimeOffset.FromUnixTimeSeconds(t).UtcDateTime.ToString("yyyy-MM-dd HH:mm:ss",Inv);}
    static string Angle(double x, bool latitude) {
      int units=(int)Math.Round(Math.Abs(x)*600000, MidpointRounding.AwayFromZero);
      return (units/600000).ToString(latitude?"00":"000",Inv) + ((units%600000)/10000.0).ToString("00.0000",Inv);
    }
    public static string Gga(Profile p, DateTime utc) {
      string body = String.Format(Inv,"GPGGA,{0:HHmmss}.00,{1},{2},{3},{4},1,08,1.0,{5:0.0},M,0.0,M,,",
        utc,Angle(p.Lat,true),p.Lat<0?"S":"N",Angle(p.Lon,false),p.Lon<0?"W":"E",p.Alt);
      int check=0;
      foreach(char c in body) check^=c;
      return "$"+body+"*"+check.ToString("X2")+"\r\n";
    }
    public static string Request(Profile p,bool table) {
      string request="GET /"+(table?"":Uri.EscapeDataString(p.Mount))+" HTTP/1.1\r\nHost: "+p.Host+":"+p.Port+
        "\r\nNtrip-Version: Ntrip/2.0\r\nUser-Agent: NTRIP SensorMap/1.0\r\nAccept: */*\r\n";
      if(!table && p.User.Length>0)
        request+="Authorization: Basic "+Convert.ToBase64String(Encoding.UTF8.GetBytes(p.User+":"+p.Password))+"\r\n";
      return request+"Connection: close\r\n\r\n";
    }
    public static void Write(Stream s,string value) {
      byte[] b=Encoding.ASCII.GetBytes(value);
      s.Write(b,0,b.Length);
    }
    public static void Connect(TcpClient client, Profile p) {
      var a=client.BeginConnect(p.Host,p.Port,null,null);
      using(var wait=a.AsyncWaitHandle) {
        if(!wait.WaitOne(8000)) throw new TimeoutException("TCP connection timed out.");
        client.EndConnect(a);
      }
      client.SendTimeout=5000;
      client.ReceiveTimeout=8000;
      client.NoDelay=true;
    }
    static string ReadLine(Stream s) {
      var b=new StringBuilder();
      while(b.Length<4096) {
        int ch=s.ReadByte();
        if(ch<0) throw new EndOfStreamException("Connection closed during HTTP response.");
        if(ch==10) return b.ToString().TrimEnd('\r');
        b.Append((char)ch);
      }
      throw new InvalidDataException("Oversized HTTP header.");
    }
    public static bool Accepted(Stream s,bool table) {
      string[] first=ReadLine(s).Split(new[]{' '},StringSplitOptions.RemoveEmptyEntries);
      if(first.Length<2 || first[0]!="HTTP/1.1") throw new Rejected("Expected HTTP/1.1. NTRIP 1 fallback is disabled.");
      switch(first[1]) {
        case "200":break;
        case "401":throw new Rejected("401 · Authentication rejected. Check organisation/username and password.");
        case "403":throw new Rejected("403 · Access denied. Check subscription and concurrent sessions.");
        case "404":throw new Rejected("404 · Mountpoint unavailable.");
        default:
          if(first[1].StartsWith("5")) throw new IOException("Temporary caster error "+first[1]);
          throw new Rejected("Unexpected HTTP response. Redirects are disabled.");
      }
      bool chunked=false;
      for(int i=0;i<80;i++) {
        string line=ReadLine(s).ToLowerInvariant();
        if(line=="") return chunked;
        if(line.StartsWith("content-type:") && (line.Contains("html") || (!table && (line.Contains("sourcetable") || line.Contains("text/") || line.Contains("json")))))
          throw new Rejected("Caster returned a document instead of the requested stream.");
        if(line.StartsWith("transfer-encoding:")) {
          if(line.Split(':')[1].Trim()!="chunked") throw new Rejected("Unsupported transfer encoding.");
          chunked=true;
        }
      }
      throw new InvalidDataException("Too many HTTP headers.");
    }
    public static string[] Table(Profile p) {
      using(var c=new TcpClient()) {
        Connect(c,p);
        var s=c.GetStream();
        Write(s,Request(p,true));
        var chunks=new Body(Accepted(s,true));
        var data=new StringBuilder();
        var b=new byte[16384];
        long until=Now+12;
        while(Now<=until && data.Length<1048576) {
          int n=s.Read(b,0,b.Length);
          if(n==0) break;
          var content=chunks.Decode(b,n);
          data.Append(Encoding.ASCII.GetString(content));
          if(data.ToString().Contains("ENDSOURCETABLE")) break;
        }
        if(!data.ToString().Contains("ENDSOURCETABLE")) throw new IOException("Incomplete sourcetable.");
        return data.ToString().Split('\n').Where(x=>x.StartsWith("STR;")).Select(x=>x.Split(';')[1].Trim())
          .Where(x=>x.Length>0 && x.Length<=160 && !x.Any(Char.IsControl)).Distinct().Take(5000).ToArray();
      }
    }
  }

  // Preserve partial chunk headers, terminators and payload across network reads.
  public class Body {
    readonly bool chunked;
    int remaining, delimiter;
    string header="";
    public bool Done;
    public Body(bool chunked) { this.chunked=chunked; }
    public byte[] Decode(byte[] data,int n) {
      if(!chunked) return data.Take(n).ToArray();
      var result=new List<byte>(n);
      for(int i=0;i<n&&!Done;i++) {
        byte b=data[i];
        if(remaining>0) {
          result.Add(b);
          if(--remaining==0) delimiter=2;
        } else if(delimiter>0) {
          if(b!=(delimiter==2?13:10)) throw new InvalidDataException("Invalid HTTP chunk terminator.");
          delimiter--;
        } else if(b==10) {
          if(!Int32.TryParse(header.Split(';')[0].Trim(),NumberStyles.HexNumber,Ntrip.Inv,out remaining)
             || remaining<0 || remaining>16777216) throw new InvalidDataException("Invalid HTTP chunk.");
          Done=remaining==0;
          header="";
        } else {
          if(header.Length>=128) throw new InvalidDataException("Chunk header too long.");
          header+=(char)b;
        }
      }
      return result.ToArray();
    }
  }

  public class Rtcm {
    readonly List<byte> pending=new List<byte>();
    public static int Crc(IList<byte> b,int n) {
      int value=0;
      for(int i=0;i<n;i++) {
        value^=b[i]<<16;
        for(int j=0;j<8;j++) value=(value<<1)^((value&0x800000)!=0?0x1864cfb:0);
      }
      return value&0xffffff;
    }
    public static long Bits(byte[] b,int offset,int count) {
      long value=0;
      for(int i=offset;i<offset+count;i++) value=(value<<1)|((b[i/8]>>(7-i%8))&1L);
      return value;
    }
    public static double Ecef(byte[] b,int offset) {
      long x=Bits(b,offset,38);
      return (x>=(1L<<37)?x-(1L<<38):x)*0.0001;
    }
    public static bool IsObservation(int id) {
      return (id>=1001&&id<=1004)||(id>=1009&&id<=1012)||(id/10>=107&&id/10<=113&&id%10>=1&&id%10<=7);
    }
    public static double? EpochLag(byte[] frame, double now,int offset) {
      if(frame.Length<13) return null;
      int id=(int)Bits(frame,24,12);
      if(!(id>=1001&&id<=1004 || id>=1071&&id<=1077)) return null;
      double epoch=Bits(frame,48,30)/1000.0;
      if(epoch>=604800) return null;
      double gps=(now-315964800+offset)%604800;
      return Math.Round((gps-epoch+907200)%604800-302400,3);
    }
    public void Feed(byte[] data, Action<byte[]> good, Action bad) {
      pending.AddRange(data);
      int i=0;
      while(i+3<=pending.Count) {
        if(pending[i]!=0xd3 || (pending[i+1]&252)!=0) {i++; continue;}
        int len=6+((pending[i+1]&3)<<8)+pending[i+2];
        if(i+len>pending.Count) break;
        var frame=pending.GetRange(i,len).ToArray();
        int expected=(frame[len-3]<<16)|(frame[len-2]<<8)|frame[len-1];
        if(len>=8 && Crc(frame,len-3)==expected) {good(frame);i+=len;}
        else {bad();i++;}
      }
      if(i>0) pending.RemoveRange(0,i);
    }
  }
}
