using System;
using System.IO;
using Microsoft.Win32;
using System.Windows.Forms;
using System.Diagnostics;
using System.Reflection;
using System.Web.Script.Serialization;

[assembly: AssemblyTitle("GNSS NTRIP Companion Setup")]
[assembly: AssemblyVersion("1.0.0.0")]

class Setup {
  const string Name="GNSS NTRIP Companion";
  const string Host="com.gnss.sensormap.ntrip";
  const string Key=@"Software\Google\Chrome\NativeMessagingHosts\"+Host;
  static readonly string Folder=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"GNSS SensorMap","App");
  static readonly string Target=Path.Combine(Folder,"GNSS-NTRIP-Companion.exe");
  static readonly string Manifest=Path.Combine(Folder,Host+".json");
  static readonly string Shortcut=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs),Name+".lnk");
  public static string Registration(string path) {
    return new JavaScriptSerializer().Serialize(new {
      name=Host,description=Name,path=path,type="stdio",
      allowed_origins=new[]{"chrome-extension://bceekaocopceldbpecklfhbjbcajkjko/","chrome-extension://aoaicclfejkfpomppichkldcccmjkjmn/"}
    });
  }
  static void Install() {
    Directory.CreateDirectory(Folder);
    using(var binary=Assembly.GetExecutingAssembly().GetManifestResourceStream("Companion"))
    using(var dest=File.Create(Target))binary.CopyTo(dest);
    File.WriteAllText(Manifest,Registration(Target));
    using(var key=Registry.CurrentUser.CreateSubKey(Key)) key.SetValue("",Manifest);
    dynamic shell=Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
    dynamic link=shell.CreateShortcut(Shortcut);
    link.TargetPath=Target;link.WorkingDirectory=Folder;link.Save();
    if(MessageBox.Show("Installed for this Windows account. Start the companion now?\n\nOpen it again from Start. To remove the app, exit it and run this installer again.",Name,MessageBoxButtons.YesNo)==DialogResult.Yes)
      Process.Start(Target);
  }
  static void Remove() {
    File.Delete(Target);
    using(var key=Registry.CurrentUser.OpenSubKey(Key)) {
      if(key!=null && String.Equals(key.GetValue("") as string,Manifest,StringComparison.OrdinalIgnoreCase)) {
        key.Close();Registry.CurrentUser.DeleteSubKey(Key,false);
      }
    }
    File.Delete(Manifest);
    File.Delete(Shortcut);
    MessageBox.Show("App and Chrome registration removed. Saved profiles and recordings remain under %LOCALAPPDATA%\\GNSS SensorMap\\Data.",Name);
  }
  [STAThread]
  static void Main() {
    Application.EnableVisualStyles();
    try {
      if(File.Exists(Target)) {
        var choice=MessageBox.Show("Exit the companion before proceeding.\n\nYes — update or repair\nNo — remove the app and keep my data\nCancel — leave unchanged",Name,MessageBoxButtons.YesNoCancel);
        if(choice==DialogResult.Cancel)return;
        if(choice==DialogResult.No) {Remove();return;}
      } else if(MessageBox.Show("Install GNSS NTRIP Companion 1.0 for this Windows account?\n\nThis registers a Chrome Native Messaging host and adds a Start menu shortcut. No caster is contacted during installation.",Name,MessageBoxButtons.OKCancel)!=DialogResult.OK)return;
      Install();
    } catch(Exception e){MessageBox.Show("Setup could not finish. Exit the companion before retrying.\n"+e.Message,Name);}
  }
}
