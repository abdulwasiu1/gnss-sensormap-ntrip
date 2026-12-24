using System;
using System.Text;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Sockets;
using System.Threading;
using System.Reflection;
using System.Collections.Generic;
using System.Web.Script.Serialization;
using SensorMap;

class Runner {
  static int tests;
  static void Check(bool ok,string detail) {
    if(!ok)throw new Exception(detail);
    tests++;
    Console.WriteLine("ok  "+detail);
  }
  static byte[] Bytes(string value){return Encoding.ASCII.GetBytes(value);}
  static byte[] Frame(int type,int counter) {
    var data=new byte[26];
    data[0]=0xd3;
    data[2]=20;
    data[3]=(byte)(type>>4);
    data[4]=(byte)((type&15)<<4);
    data[5]=12;
    data[9]=(byte)(counter*4);
    int crc=Rtcm.Crc(data,23);
    data[23]=(byte)(crc>>16);data[24]=(byte)(crc>>8);data[25]=(byte)crc;
    return data;
  }
  static string ReadTo(Stream s,string delimiter) {
    string text="";
    while(text.Length<2048&&!text.EndsWith(delimiter)) {
      int ch=s.ReadByte();if(ch==-1)break;
      text+=(char)ch;
    }
    return text;
  }
  static void TestStream(bool reject) {
    var server=new TcpListener(IPAddress.Loopback,0);
    server.Start();
    var p=new Profile{Host="127.0.0.1",Port=((IPEndPoint)server.LocalEndpoint).Port,Consent=true,
      User="test",Password="dummy",Mount="TEST_RTK",Repeat=5,Record=true,Events=true,Expected="1074,1084"};
    var run=new MonitorRun(p);
    try {
      run.Start();
      var connect=server.AcceptTcpClientAsync();
      Check(connect.Wait(6000),"local caster accepts TCP");
      using(var connection=connect.Result) {
        connection.ReceiveTimeout=8000;
        var s=connection.GetStream();
        var header=ReadTo(s,"\r\n\r\n");
        Check(header.StartsWith("GET /TEST_RTK HTTP/1.1\r\n")&&header.Contains("Ntrip-Version: Ntrip/2.0"),"HTTP/1.1 with NTRIP 2");
        Check(!header.Contains("GGA")&&!connection.Client.Poll(130000,SelectMode.SelectRead),"no test position before acceptance");
        if(reject) {
          Ntrip.Write(s,"HTTP/1.1 401 Unauthorized\r\n\r\n");
          int next;
          try {next=s.ReadByte();}
          catch(IOException e) {
            var socket=e.InnerException as SocketException;
            if(socket==null || socket.SocketErrorCode!=SocketError.ConnectionReset)throw;
            // A caster can see RST when the client closes with unread error headers.
            next=-1;
          }
          Check(next==-1,"rejection closes without GGA");
          Check(SpinWait.SpinUntil(()=>!run.Running,2000)&&run.Note.Contains("401")&&run.Ggas==0,"401 pauses monitoring");
          return;
        }
        Ntrip.Write(s,"HTTP/1.1 200 OK\r\nContent-Type: gnss/data\r\nTransfer-Encoding: chunked\r\n\r\n");
        var fix=ReadTo(s,"\r\n");
        Check(fix.StartsWith("$GPGGA,")&&fix.Contains(",2439.4800,N,04640.6800,E,"),"test position after HTTP 200");
        int crc=0;
        foreach(var c in fix.Split('*')[0].Skip(1))crc^=c;
        Check(fix.EndsWith("*"+crc.ToString("X2")+"\r\n"),"GGA checksum");
        var valid=Frame(1074,1);
        var bad=Frame(1084,2);bad[7]^=1;
        var payload=valid.Concat(bad).Concat(Frame(1005,1)).ToArray();
        Ntrip.Write(s,payload.Length.ToString("x")+"\r\n");
        s.Write(payload,0,6);s.Write(payload,6,payload.Length-6);Ntrip.Write(s,"\r\n");
        Check(SpinWait.SpinUntil(()=>run.Frames==2,2500)&&run.Errors==1&&run.Total==payload.Length,"fragmented frames, bad CRC and chunk headers");
        Check(run.FirstObs>0,"observation frame recognized");
        Check(ReadTo(s,"\r\n").StartsWith("$GPGGA,"),"repeat GGA on same socket");
        Check(run.State==2,"observation gap is detected");
        Check(Directory.GetFiles(run.Store.Folder,"hour-*.rtcm3").Select(f=>new FileInfo(f).Length).Sum()==52,"recording keeps only valid frames");
        Check(Directory.GetFiles(run.Store.Folder,"event-*.rtcm3").Any(),"pre-event capture");
        lock(run.Gate)Check(run.Store.Sample().StartsWith("Saved "),"manual sample");
        string snap=Files.Json(run.Snapshot(0,0));
        Check(!snap.Contains("dummy")&&!snap.Contains("$GPGGA")&&!snap.Contains("Authorization"),"dashboard excludes login and raw GGA");
        Check(snap.Contains("1074")&&snap.Contains("1005"),"message list");
      }
      Check(SpinWait.SpinUntil(()=>run.Attempts>=2,5000),"reconnect after disconnect");
    } finally {run.Stop();server.Stop();}
  }
  static void TestTable() {
    var server=new TcpListener(IPAddress.Loopback,0);server.Start();
    var p=new Profile{Host="127.0.0.1",Port=((IPEndPoint)server.LocalEndpoint).Port,User="test",Password="dummy"};
    try {
      var table=System.Threading.Tasks.Task.Factory.StartNew(()=>Ntrip.Table(p));
      using(var conn=server.AcceptTcpClient()){
        var s=conn.GetStream();string request=ReadTo(s,"\r\n\r\n");
        Check(!request.Contains("Authorization")&&!request.Contains("GGA")&&request.Contains("Ntrip/2.0"),"anonymous v2 sourcetable");
        Ntrip.Write(s,"HTTP/1.1 200 OK\r\nContent-Type: gnss/sourcetable\r\n\r\nSTR;RTK;gps\r\nSTR;VRS;test\r\nENDSOURCETABLE\r\n");
        Check(table.Wait(3000)&&String.Join(",",table.Result)=="RTK,VRS","mountpoint discovery");
      }
    } finally {server.Stop();}
  }
  [STAThread]
  public static void Main() {
    var folder=Path.Combine(Path.GetTempPath(),"ntrip-check-"+Guid.NewGuid().ToString("N"));
    Files.Root=folder;
    try {
      var p=new Profile();
      bool blocked=false;
      try {p.Validate();} catch(Exception){blocked=true;}
      Check(blocked,"plain TCP requires opt-in");
      p.Consent=true;p.Validate();
      Check(Rtcm.Crc(Bytes("123456789"),9)==0xcde703,"CRC-24Q standard check");
      Check(!Rtcm.IsObservation(1005)&&Rtcm.IsObservation(1087),"reference and observation distinction");
      foreach(string value in new[]{"ICY 200 OK","HTTP/1.0 200 OK","HTTP/1.1 301 Moved","HTTP/1.1 403 Denied","HTTP/1.1 404 Missing","HTTP/1.1 200 OK\r\nContent-Type: gnss/sourcetable"}) {
        bool rejected=false;
        try{Ntrip.Accepted(new MemoryStream(Bytes(value+"\r\n\r\n")),false);}
        catch(Rejected){rejected=true;}
        Check(rejected,"reject "+value.Split('\r')[0]);
      }
      var decoder=new Body(true);
      var bytes=new List<byte>();
      foreach(byte b in Bytes("3;mode=a\r\nABC\r\n1\r\nD\r\n0\r\n\r\n"))bytes.AddRange(decoder.Decode(new[]{b},1));
      Check(decoder.Done&&Encoding.ASCII.GetString(bytes.ToArray())=="ABCD","one-byte chunk boundaries");
      var path=Path.Combine(folder,"single-test.dat");
      p.User="test";p.Password="test-only";
      Files.Store(path,p);
      Check(!Encoding.UTF8.GetString(File.ReadAllBytes(path)).Contains(p.Password)&&Files.Load<Profile>(path).Password==p.Password,"Windows account protection round trip");
      var a=new Archive(p);
      var old=Path.Combine(a.Folder,"hour-20000101-10.rtcm3");
      var custom=Path.Combine(a.Folder,"manual.rtcm3");
      foreach(var x in new[]{old,custom}){File.WriteAllText(x,"x");File.SetLastWriteTimeUtc(x,DateTime.UtcNow.AddDays(-10));}
      a=new Archive(p);
      Check(!File.Exists(old)&&File.Exists(custom),"automatic retention preserves user files");
      long end=Ntrip.Now;
      foreach(int t in new[]{6,5,3,2,1})a.Add(new object[]{end-t,10,1,0,null,0,2,1,0});
      a.Report(DateTime.UtcNow.ToString("yyyyMMdd"));
      Check(new Archive(p).Range(end-6,end).Length==5,"history survives restart and preserves gaps");
      var setup=Assembly.LoadFile(Path.GetFullPath(@"downloads\GNSS-NTRIP-Companion-Setup.exe"));
      using(var stream=setup.GetManifestResourceStream("Companion"))
      using(var copy=new MemoryStream()) {
        stream.CopyTo(copy);Check(copy.ToArray().SequenceEqual(File.ReadAllBytes(@"build\Companion.exe")),"setup contains exact companion binary");
      }
      string reg=(string)setup.GetType("Setup").GetMethod("Registration").Invoke(null,new object[]{@"C:\Example\app.exe"});
      Check(reg.Contains(Bridge.StoreId)&&reg.Contains(Bridge.LocalId)&&!reg.Contains("*"),"registration restricted to store and unpacked IDs");
      using(var panel=new Dashboard()) {
        Check(panel.Run.P.Host=="ksacors.geoportal.sa" && !panel.Run.Running,"settings open without starting a connection");
        var read=Files.Json(panel.Command(new Command{action="read"}));
        Check(read.Contains("\"configured\":false"),"first launch requires consent");
      }
      Files.Store(Path.Combine(folder,"profiles.dat"),new Dictionary<string,Profile>{{"Sample",p}});
      using(var panel=new Dashboard()) {
        Check(panel.Run.P.Password==p.Password&&!panel.Run.Running,"saved profile loads without contacting caster");
        Check(!Files.Json(panel.Command(new Command{action="read"})).Contains(p.Password),"native reply does not expose saved password");
      }
      TestTable();TestStream(true);TestStream(false);
      Console.WriteLine(tests+" checks passed");
    } finally {
      if(Directory.Exists(folder)&&Path.GetDirectoryName(folder).TrimEnd('\\')==Path.GetTempPath().TrimEnd('\\')&&Path.GetFileName(folder).StartsWith("ntrip-check-"))
        Directory.Delete(folder,true);
    }
  }
}
