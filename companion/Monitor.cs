using System;
using System.IO;
using System.Linq;
using System.Net.Sockets;
using System.Collections.Generic;
using System.Threading;

namespace SensorMap {
  public class MonitorRun {
    public readonly Profile P;
    public readonly Archive Store;
    public readonly string Instance=Guid.NewGuid().ToString("N");
    public readonly object Gate=new object();
    readonly ManualResetEvent stopped=new ManualResetEvent(false);
    readonly Dictionary<int,long[]> types=new Dictionary<int,long[]>();
    readonly List<object[]> events=new List<object[]>();
    public bool Running;
    public string Note="Ready", Tcp="Not checked", Table="Not checked";
    public int State=5;
    public long Total,Frames,Errors,Ggas,Attempts,Started,Accepted,FirstFrame,FirstObs,LastObs,LastGga;
    long tick,bytes,frames,errors,obs,ggas,lastGps;
    double? lag,distance;
    int? station;
    TcpClient client;
    public MonitorRun(Profile p) { P=p;Store=new Archive(p); }
    void Log(string reason) {
      events.Insert(0,new object[]{Ntrip.Now,reason});
      if(events.Count>40)events.RemoveAt(events.Count-1);
    }
    void Status(int state,string note) {
      if(State!=state||Note!=note)Log(note);
      State=state;
      Note=note;
    }
    public void Start() {
      lock(Gate) {
        P.Validate();
        if(Running||stopped.WaitOne(0)) return;
        tick=Started=Ntrip.Now;
        Running=true;
        Status(4,"Connecting to caster");
        ThreadPool.QueueUserWorkItem(delegate { Loop(); });
        if(P.Probes)ThreadPool.QueueUserWorkItem(delegate { Probe(); });
        else Tcp=Table="Single stream · separate checks off";
      }
    }
    public void Stop() {
      lock(Gate) {
        stopped.Set();
        if(client!=null)client.Close();
        if(Running) Advance(Ntrip.Now);
        Running=false;
        Status(5,"Monitoring stopped");
      }
    }
    void Probe() {
      long nextTcp=0,nextTable=0;
      do {
        if(Ntrip.Now>=nextTcp) {
          try {using(var c=new TcpClient()) Ntrip.Connect(c,P); Tcp="Port reachable"; }
          catch(Exception){Tcp="TCP check failed";}
          nextTcp=Ntrip.Now+P.TcpSeconds;
        }
        if(!stopped.WaitOne(0)&&Ntrip.Now>=nextTable) {
          try {var names=Ntrip.Table(P);Table=names.Length+" listed · "+(names.Contains(P.Mount)?"mountpoint present":"mountpoint absent");}
          catch(Exception){Table="Public table unavailable";}
          nextTable=Ntrip.Now+P.TableSeconds;
        }
      }while(!stopped.WaitOne(1000));
    }
    public void Advance(long now) {
      if(!Running||now==tick)return;
      if(now<tick||now-tick>4) {
        Log("Clock change or monitoring gap. Missing seconds excluded.");
        tick=now; bytes=frames=errors=obs=ggas=0;lag=null;
        return;
      }
      while(tick<now) {
        if(Accepted>0) {
          long age=tick-(LastObs==0?Accepted:LastObs);
          if(age>=P.Gap) Status(2,"No fresh observations");
          else if(LastObs>0) {
            bool degraded=errors>0||(lag.HasValue&&Math.Abs(lag.Value)>=P.Gap);
            Status(degraded?1:0,degraded?"Check CRC or GPS epoch lag":"Receiving valid observations");
          }
        }
        Store.Add(new object[]{tick,bytes,frames,errors,lag,LastObs==0?null:(object)Math.Max(0,tick-LastObs),State,obs,ggas});
        bytes=frames=errors=obs=ggas=0;
        lag=null;
        tick++;
      }
    }
    public void Valid(byte[] frame) {
      int id=(int)Rtcm.Bits(frame,24,12);
      long now=Ntrip.Now;
      frames++;Frames++;
      if(FirstFrame==0)FirstFrame=now;
      if(!types.ContainsKey(id)) types[id]=new long[]{0,0};
      types[id][0]++;
      types[id][1]=now;
      Store.Frame(now,frame);
      if(Rtcm.IsObservation(id)&&frame.Length>=13) {
        obs++;
        int family=id/10;
        bool glo=family==108||id==1009||id==1010||id==1011||id==1012;
        long epoch=Rtcm.Bits(frame,48,glo&&id<1013?27:30);
        // Do not let repeated copies of the same epoch hide a stalled stream.
        int system=id<1009?107:id<=1012?108:family;
        long previous;
        if(!epochs.TryGetValue(system,out previous)||epoch!=previous) {
          epochs[system]=epoch;
          LastObs=now;
          if(FirstObs==0)FirstObs=now;
        }
        var value=Rtcm.EpochLag(frame,DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()/1000.0,P.Offset);
        if(value.HasValue) {lag=value;lastGps=now;gpsLag=value;}
      }
      if((Rtcm.IsObservation(id)||id==1005||id==1006)&&frame.Length>=9) {
        int current=(int)Rtcm.Bits(frame,36,12);
        if(station.HasValue&&current!=station.Value) {Log("Reference ID changed from "+station+" to "+current);distance=null;}
        station=current;
      }
      if((id==1005||id==1006)&&frame.Length>=25) {
        double x=Rtcm.Ecef(frame,58),y=Rtcm.Ecef(frame,98),z=Rtcm.Ecef(frame,138);
        double lat=P.Lat*Math.PI/180,lon=P.Lon*Math.PI/180;
        double east=-Math.Sin(lon)*x+Math.Cos(lon)*y;
        double radius=6378137/Math.Sqrt(1-0.00669437999014*Math.Pow(Math.Sin(lat),2));
        double north=-Math.Sin(lat)*(x*Math.Cos(lon)+y*Math.Sin(lon))+Math.Cos(lat)*z+
          0.00669437999014*radius*Math.Sin(lat)*Math.Cos(lat);
        distance=Math.Round(Math.Sqrt(east*east+north*north),1);
      }
    }
    readonly Dictionary<int,long> epochs=new Dictionary<int,long>();
    double? gpsLag;
    void SendGga(Stream stream) {
      Ntrip.Write(stream,Ntrip.Gga(P,DateTime.UtcNow));
      lock(Gate){Advance(Ntrip.Now); LastGga=Ntrip.Now;ggas++;Ggas++;}
    }
    void Session() {
      using(var c=new TcpClient()) {
        lock(Gate) {
          if(!Running)return;
          client=c;
          Attempts++;
          FirstObs=FirstFrame=LastObs=Accepted=lastGps=0;
          epochs.Clear();gpsLag=null;
          if(Attempts==1)Status(4,"Connecting to caster");
          else Status(3,"Reconnecting to caster");
        }
        Ntrip.Connect(c,P);
        if(stopped.WaitOne(0))return;
        var stream=c.GetStream();
        Ntrip.Write(stream,Ntrip.Request(P,false));
        var body=new Body(Ntrip.Accepted(stream,false));
        if(stopped.WaitOne(0))return;
        lock(Gate) {
          Advance(Ntrip.Now);
          Accepted=Ntrip.Now;
          Status(4,"HTTP 200 · Waiting for RTCM observations");
        }
        SendGga(stream);
        var decoder=new Rtcm();
        var buffer=new byte[32768];
        while(!stopped.WaitOne(0)) {
          long now=Ntrip.Now;
          lock(Gate) {
            Advance(now);
            if(now-(LastObs==0?Accepted:LastObs)>=(LastObs==0?Math.Max(30,P.Stall):P.Stall))
              throw new TimeoutException("Observation stream stalled");
          }
          if(now-LastGga>=P.Repeat)SendGga(stream);
          if(!c.Client.Poll(200000,SelectMode.SelectRead))continue;
          int n=stream.Read(buffer,0,buffer.Length);
          if(n==0)throw new EndOfStreamException("Caster closed the connection");
          byte[] payload=body.Decode(buffer,n);
          lock(Gate) {
            if(!Running)return;
            Advance(Ntrip.Now);
            Total+=payload.Length;
            bytes+=payload.Length;
            decoder.Feed(payload,Valid,delegate {errors++; Errors++;});
          }
          if(body.Done) throw new EndOfStreamException("Stream ended");
        }
      }
    }
    void Loop() {
      int delay=2;
      while(!stopped.WaitOne(0)) {
        try {Session();}
        catch(Rejected e) {
          lock(Gate) {
            if(!Running)return;
            Advance(Ntrip.Now);Running=false;stopped.Set();Accepted=0;
            Status(5,e.Message);
          }
          return;
        }
        catch(Exception e) {
          lock(Gate) {
            if(!Running)return;
            Advance(Ntrip.Now);
            if(LastObs>0)delay=2;
            Accepted=0;
            string what=e is SocketException?"DNS or TCP connection failed":e is IOException||e is TimeoutException?e.Message:"Stream could not be read";
            Status(3,what+" · Retrying in "+delay+" s");
          }
          for(int i=0;i<delay&&!stopped.WaitOne(1000);i++) lock(Gate) Advance(Ntrip.Now);
          delay=Math.Min(30,delay*2);
        }
      }
    }
    public object Snapshot(long from,long until) {
      lock(Gate) {
        long now=Ntrip.Now;
        Advance(now);
        long end=until>0?Math.Min(until,now):now;
        long begin=Math.Max(end-7200,from<=0?end-300:from);
        return new {version="1.0.0",instance=Instance, running=Running, configured=P.Consent, state=State,note=Note,
          host=P.Host+":"+P.Port,mount=P.Mount,threshold=P.Gap,period=P.Repeat,tcp=Tcp,table=Table,record=P.Record,warning=Store.Warning,
          start=Started,accepted=Accepted,first=FirstFrame,firstObs=FirstObs,lastObs=LastObs,lastGga=LastGga,ggaCount=Ggas,
          lag=now-lastGps<P.Gap?gpsLag:null, station=station, distance=distance, attempts=Attempts,total=Total,crc=Errors,
          types=types.OrderBy(x=>x.Key).Select(x=>new long[]{x.Key,x.Value[0],x.Value[1]}).ToArray(),
          missing=P.ExpectedTypes().Where(id=>Running&&Accepted>0&&now-Accepted>=P.MissingSeconds&&
            (!types.ContainsKey(id)||now-types[id][1]>=P.MissingSeconds)).ToArray(),
          events=events.ToArray(),at=now,begin=begin,end=end,rows=Store.Range(begin,end)};
      }
    }
  }
}
