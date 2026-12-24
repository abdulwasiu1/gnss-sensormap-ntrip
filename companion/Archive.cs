using System;
using System.IO;
using System.Linq;
using System.Collections.Generic;
using System.Text;
using System.Security.Cryptography;
using System.Web.Script.Serialization;

namespace SensorMap {
  public static class Files {
    public static string Root=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"GNSS SensorMap","Data");
    public static string Id(string text) {
      using(var sha=SHA256.Create())
        return BitConverter.ToString(sha.ComputeHash(Encoding.UTF8.GetBytes(text))).Replace("-","").Substring(0,24);
    }
    public static string Bucket(Profile p) {
      return Path.Combine(Root,Id(p.Host.ToLowerInvariant()+":"+p.Port+"/"+p.Mount+" "+p.Lat.ToString("R",Ntrip.Inv)+","+p.Lon.ToString("R",Ntrip.Inv)+","+p.Alt.ToString("R",Ntrip.Inv)));
    }
    public static string Json(object value) {return new JavaScriptSerializer().Serialize(value);}
    public static void Store(string path,object value) {
      Directory.CreateDirectory(Root);
      var bytes=ProtectedData.Protect(Encoding.UTF8.GetBytes(Json(value)),null,DataProtectionScope.CurrentUser);
      File.WriteAllBytes(path+".tmp",bytes);
      if(File.Exists(path)) File.Replace(path+".tmp",path,null);
      else File.Move(path+".tmp",path);
    }
    public static T Load<T>(string path) {
      var bytes=ProtectedData.Unprotect(File.ReadAllBytes(path),null,DataProtectionScope.CurrentUser);
      return new JavaScriptSerializer().Deserialize<T>(Encoding.UTF8.GetString(bytes));
    }
  }

  // All times are UTC. A missing row is an unobserved second.
  public class Archive {
    public readonly string Folder;
    public string Warning="";
    readonly Profile config;
    readonly SortedDictionary<long,object[]> rows=new SortedDictionary<long,object[]>();
    readonly Queue<Tuple<long,byte[]>> recent=new Queue<Tuple<long,byte[]>>();
    long buffered, captureUntil, cleanAt;
    string capturePath;
    string day;
    public Archive(Profile p) {
      config=p;
      Folder=Files.Bucket(p);
      Directory.CreateDirectory(Folder);
      long now=Ntrip.Now;
      foreach(var path in Directory.GetFiles(Folder,"quality-????????.csv").OrderByDescending(s=>s).Take(2)) {
        foreach(string line in File.ReadLines(path)) {
          var fields=line.Split(',');
          if(fields.Length!=9)continue;
          long t;
          if(!long.TryParse(fields[0],out t)||t<now-86400||t>=now)continue;
          try { rows[t]=fields.Select(v=>v==""?null:(object)Double.Parse(v,Ntrip.Inv)).ToArray(); }
          catch(FormatException) {Warning="Skipped an incomplete history record.";}
        }
      }
      try {Clean(now); Report(DateTime.UtcNow.AddDays(-1).ToString("yyyyMMdd"));} catch(IOException) {Warning="Check recording folder access.";}
    }
    public object[][] Range(long from,long until) {
      var list=new List<object[]>();
      for(long t=Math.Max(from,until-7200); t<until;t++) {
        object[] r;
        if(rows.TryGetValue(t,out r))list.Add(r);
      }
      return list.ToArray();
    }
    static void Append(string path,byte[] bytes) {
      using(var stream=new FileStream(path,FileMode.Append,FileAccess.Write,FileShare.Read))
        stream.Write(bytes,0,bytes.Length);
    }
    void Trim(long t) {
      while(recent.Count>0 && (recent.Peek().Item1<t-30 || buffered>4194304))
        buffered-=recent.Dequeue().Item2.Length;
    }
    public void Frame(long t,byte[] bytes) {
      recent.Enqueue(Tuple.Create(t,bytes));
      buffered+=bytes.Length;
      Trim(t);
      try {
        if(config.Record) Append(Path.Combine(Folder,"hour-"+Utc(t,"yyyyMMdd-HH")+".rtcm3"),bytes);
        if(config.Events&&t<=captureUntil&&capturePath!=null) Append(capturePath,bytes);
      } catch(Exception) { Warning="Recording write failed. Check disk space and folder access."; }
    }
    public string Sample() {
      Trim(Ntrip.Now);
      if(recent.Count==0) return "No recent valid frames.";
      var file=Path.Combine(Folder,"sample-"+Utc(Ntrip.Now,"yyyyMMdd-HHmmss")+".rtcm3");
      File.WriteAllBytes(file,recent.SelectMany(b=>b.Item2).ToArray());
      return "Saved "+Path.GetFileName(file);
    }
    static string Utc(long tick,string format) {
      return DateTimeOffset.FromUnixTimeSeconds(tick).UtcDateTime.ToString(format,Ntrip.Inv);
    }
    void Clean(long t) {
      cleanAt=t+3600;
      foreach(var file in Directory.GetFiles(Folder)) {
        string name=Path.GetFileName(file);
        if(System.Text.RegularExpressions.Regex.IsMatch(name,@"^(hour-\d{8}-\d{2}|event-\d{8}-\d{6})\.rtcm3$") &&
           File.GetLastWriteTimeUtc(file)<DateTime.UtcNow.AddDays(-config.Days)) File.Delete(file);
        if(System.Text.RegularExpressions.Regex.IsMatch(name,@"^quality-\d{8}\.csv$") &&
           File.GetLastWriteTimeUtc(file)<DateTime.UtcNow.AddDays(-2)) File.Delete(file);
      }
    }
    public void Add(object[] row) {
      long t=Convert.ToInt64(row[0]);
      rows[t]=row;
      while(rows.Count>0 && rows.First().Key<t-86400)rows.Remove(rows.First().Key);
      string date=Utc(t,"yyyyMMdd");
      try {
        string line=String.Join(",",row.Select(x=>Convert.ToString(x,Ntrip.Inv)));
        File.AppendAllText(Path.Combine(Folder,"quality-"+date+".csv"),line+"\n");
        if(day!=null && day!=date) Report(day);
        day=date;
        if(cleanAt<=t)Clean(t);
        int state=Convert.ToInt32(row[6]);
        if(config.Events && (state==2||state==3)) {
          if(captureUntil<t) {
            Trim(t);
            capturePath=Path.Combine(Folder,"event-"+Utc(t,"yyyyMMdd-HHmmss")+".rtcm3");
            File.WriteAllBytes(capturePath,recent.SelectMany(b=>b.Item2).ToArray());
          }
          captureUntil=t+30;
        }
      } catch(Exception) {Warning="A history or recording write failed. Check disk space and permissions.";}
    }
    public void Report(string date) {
      string file=Path.Combine(Folder,"quality-"+date+".csv");
      if(!File.Exists(file))return;
      var entries=new SortedDictionary<long,string[]>();
      foreach(string line in File.ReadLines(file)) {
        var v=line.Split(',');
        long stamp;
        if(v.Length==9&&long.TryParse(v[0],out stamp))entries[stamp]=v;
      }
      long total=0,good=0,crc=0,prev=0,run=0,max=0,when=0,frames=0,sends=0;
      foreach(var pair in entries) {
        var v=pair.Value;
        total+=long.Parse(v[1]); frames+=long.Parse(v[2]); crc+=long.Parse(v[3]); sends+=long.Parse(v[8]);
        if(v[6]=="0")good++;
        run=v[6]=="2"||v[6]=="3"?(pair.Key==prev+1?run+1:1):0;
        if(run>max){max=run;when=pair.Key-max+1;}
        prev=pair.Key;
      }
      File.WriteAllText(Path.Combine(Folder,"daily-"+date+".csv"),
        "day_utc,recorded_s,unmonitored_s,streaming_s,bytes,valid_frames,crc_errors,gga_sent,longest_interruption_s,start_utc\n"+
        String.Join(",",new object[]{date,entries.Count,86400-entries.Count,good,total,frames,crc,sends,max,max>0?Ntrip.Stamp(when):""})+"\n");
    }
  }
}
