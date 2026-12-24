using System;
using System.IO;
using System.IO.Pipes;
using System.Text;
using System.Threading;
using System.Security.Principal;
using System.Security.AccessControl;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using System.Reflection;

[assembly: AssemblyTitle("GNSS NTRIP Companion")]
[assembly: AssemblyVersion("1.0.0.0")]
namespace SensorMap {
  public class Command {
    public string action {get;set;}
    public long from {get;set;}
    public long until {get;set;}
    public double lat {get;set;}
    public double lon {get;set;}
  }

  public static class Bridge {
    public const string Host="com.gnss.sensormap.ntrip";
    public const string StoreId="bceekaocopceldbpecklfhbjbcajkjko";
    public const string LocalId="aoaicclfejkfpomppichkldcccmjkjmn";
    static string Pipe {get{return Host+"."+WindowsIdentity.GetCurrent().User.Value;}}
    public static void Send(Stream stream,string text) {
      var b=Encoding.UTF8.GetBytes(text);
      if(b.Length>=1048576)b=Encoding.UTF8.GetBytes("{\"error\":\"Response too large. Select a smaller range.\"}");
      stream.Write(BitConverter.GetBytes(b.Length),0,4);
      stream.Write(b,0,b.Length);
      stream.Flush();
    }
    public static string Read(Stream stream,int maximum) {
      var r=new BinaryReader(stream);
      int n=r.ReadInt32();
      if(n<1||n>maximum)throw new InvalidDataException();
      byte[] b=r.ReadBytes(n);
      if(b.Length!=n)throw new EndOfStreamException();
      return Encoding.UTF8.GetString(b);
    }
    static string Ask(string payload) {
      using(var pipe=new NamedPipeClientStream(".",Pipe,PipeDirection.InOut,PipeOptions.None,TokenImpersonationLevel.Identification)) {
        try {pipe.Connect(800);}
        catch(TimeoutException){return Files.Json(new{installed=true,offline=true});}
        Send(pipe,payload);
        return Read(pipe,1048575);
      }
    }
    public static void Listen(Dashboard app) {
      var thread=new Thread(new ThreadStart(delegate {
        var permissions=new PipeSecurity();
        permissions.SetAccessRuleProtection(true,false);
        permissions.AddAccessRule(new PipeAccessRule(new SecurityIdentifier(WellKnownSidType.NetworkSid,null),PipeAccessRights.FullControl,AccessControlType.Deny));
        permissions.AddAccessRule(new PipeAccessRule(WindowsIdentity.GetCurrent().User,PipeAccessRights.FullControl,AccessControlType.Allow));
        while(!app.IsDisposed) {
          try {
            using(var pipe=new NamedPipeServerStream(Pipe,PipeDirection.InOut,1,PipeTransmissionMode.Byte,PipeOptions.None,65536,65536,permissions)) {
              pipe.WaitForConnection();
              try {
                var cmd=new JavaScriptSerializer().Deserialize<Command>(Read(pipe,4096));
                object reply=app.Invoke(new Func<object>(()=>app.Command(cmd)));
                Send(pipe,Files.Json(reply));
              } catch(Exception e) {
                Send(pipe,Files.Json(new{error=e.GetBaseException().Message}));
              }
            }
          } catch(Exception) {Thread.Sleep(300);}
        }
      }));
      thread.IsBackground=true;thread.Start();
    }
    [STAThread]
    public static void Main(string[] args) {
      if(args.Length>0) {
        if(args[0]!="chrome-extension://"+StoreId+"/"&&args[0]!="chrome-extension://"+LocalId+"/")return;
        try {
          var input=Console.OpenStandardInput();
          var output=Console.OpenStandardOutput();
          while(true) {
            string request=Read(input,4096);
            Send(output,Ask(request));
          }
        } catch(IOException){} catch(UnauthorizedAccessException){}
        return;
      }
      bool first;
      using(var guard=new Mutex(true,@"Local\"+Pipe,out first)) {
        if(!first) {try {Ask("{\"action\":\"settings\"}");}catch(Exception){}return;}
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        try {Application.Run(new Dashboard());}
        catch(Exception e) {MessageBox.Show(e.GetBaseException().Message,"GNSS NTRIP Companion");}
      }
    }
  }
}
