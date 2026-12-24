using System;
using System.Text;
using System.Collections.Generic;
using System.Linq;
using System.IO;
using System.Drawing;
using System.Windows.Forms;
using System.Threading;
using System.Diagnostics;
using System.Net.Sockets;
using System.Web.Script.Serialization;

namespace SensorMap {
  public class Dashboard : Form {
    readonly Dictionary<string,TextBox> boxes=new Dictionary<string,TextBox>();
    readonly ComboBox mounts=new ComboBox(), names=new ComboBox();
    readonly CheckBox probes=new CheckBox(),record=new CheckBox(),events=new CheckBox(),consent=new CheckBox();
    readonly Label status=new Label();
    readonly NotifyIcon tray=new NotifyIcon();
    readonly string file=Path.Combine(Files.Root,"profiles.dat");
    readonly TableLayoutPanel form=new TableLayoutPanel();
    Dictionary<string,Profile> profiles=new Dictionary<string,Profile>();
    string selected;
    public MonitorRun Run;
    public Dashboard() {
      Text="GNSS NTRIP Companion 1.0";
      Font=new Font("Segoe UI",10);
      ClientSize=new Size(795,675);
      MinimumSize=new Size(660,510);
      BackColor=Color.White;
      AutoScroll=true;
      form.AutoSize=true;
      form.Dock=DockStyle.Top;
      form.Padding=new Padding(16);
      form.ColumnCount=4;
      for(int i=0;i<4;i++)form.ColumnStyles.Add(new ColumnStyle(SizeType.Percent,i%2==0?22:28));
      Controls.Add(form);
      Full(new Label{Text="NTRIP 2   /   Plain TCP   /   Test GGA after acceptance",Font=new Font(Font,FontStyle.Bold),ForeColor=Color.Teal,AutoSize=true});
      names.Width=180;
      Field("Profile",names);
      Field("Mountpoint",mounts);
      names.SelectedIndexChanged+=delegate {
        if(names.SelectedItem!=null) Fill(names.SelectedItem.ToString());
      };
      Pair("Caster","Host","TCP port","Port");
      Pair("Organisation/user","User","Password","Password");
      boxes["Password"].UseSystemPasswordChar=true;
      Pair("Latitude °","Lat","Longitude °","Lon");
      Pair("Altitude m","Alt","GGA repeat s","Repeat");
      Pair("Gap warning s","Gap","Reconnect s","Stall");
      Pair("GPS minus UTC s","Offset","Retention days","Days");
      Pair("TCP check s","TcpSeconds","Table check s","TableSeconds");
      Pair("Expected IDs","Expected","Missing after s","MissingSeconds");
      Check(probes,"Run additional TCP and public sourcetable checks while streaming");
      Check(record,"Record validated RTCM frames in hourly files");
      Check(events,"Save up to 30 s of frames before and 30 s after interruptions");
      Full(new Label{Text="Enter expected IDs separated by commas. Automatic retention applies to hourly and event files.",AutoSize=true});
      Check(consent,"I allow this caster to receive my login and test position without encryption.");
      consent.ForeColor=Color.DarkRed;
      foreach(string key in new[]{"Host","Port","User","Password","Lat","Lon","Alt"})boxes[key].TextChanged+=delegate{consent.Checked=false;};
      mounts.TextChanged+=delegate{consent.Checked=false;};
      boxes["Host"].TextChanged+=delegate{boxes["Password"].Clear();};
      boxes["Port"].TextChanged+=delegate{boxes["Password"].Clear();};
      var tools=new FlowLayoutPanel{AutoSize=true,Dock=DockStyle.Fill};
      Add(tools,"Test TCP",delegate {CheckCaster(false);});
      Add(tools,"List mounts",delegate {CheckCaster(true);});
      Add(tools,"Save profile",delegate {SaveProfile(false);});
      Add(tools,"Save && start",delegate {SaveProfile(true);});
      Add(tools,"Stop",delegate {Run.Stop();});
      Add(tools,"Save sample",delegate {lock(Run.Gate)MessageBox.Show(Run.Store.Sample());});
      Add(tools,"Files",delegate {OpenFiles();});
      Add(tools,"Forget profile",delegate {Forget();});
      Add(tools,"Minimize to tray",delegate {Hide();});
      Add(tools,"Exit",delegate {Close();});
      Full(tools);
      status.AutoSize=true;
      status.ForeColor=Color.DarkSlateGray;
      status.MaximumSize=new Size(700,0);
      Full(status);
      if(File.Exists(file)) {
        profiles=Files.Load<Dictionary<string,Profile>>(file);
      }
      if(profiles.Count==0)profiles["Default"]=new Profile();
      names.Items.AddRange(profiles.Keys.ToArray());
      names.SelectedIndex=0;
      Run=new MonitorRun(profiles[selected]);
      tray.Icon=SystemIcons.Application;
      tray.Text="GNSS NTRIP Companion";
      tray.DoubleClick+=delegate {Reveal();};
      tray.ContextMenu=new ContextMenu(new MenuItem[]{
        new MenuItem("Open",delegate{Reveal();}),new MenuItem("Stop monitoring",delegate{Run.Stop();}),
        new MenuItem("Exit",delegate{Close();})});
      tray.Visible=true;
      var timer=new System.Windows.Forms.Timer{Interval=1000};
      timer.Tick+=delegate {
        status.Text=Run.P.Host+" / "+Run.P.Mount+"   ·   "+Run.Note+"   ·   "+Run.Total+" B   ·   "+Run.Frames+" valid frames\n"+Run.Store.Warning;
      };
      timer.Start();
      FormClosing+=delegate {Run.Stop();timer.Stop();tray.Dispose();};
      Resize+=delegate {if(WindowState==FormWindowState.Minimized)Hide();};
      Shown+=delegate {Bridge.Listen(this);};
    }
    void Full(Control control) {
      form.Controls.Add(control);
      form.SetColumnSpan(control,4);
      control.Margin=new Padding(3,5,3,5);
    }
    void Check(CheckBox box,string label) {
      box.AutoSize=true; box.Text=label;Full(box);
    }
    void Field(string label,Control input) {
      form.Controls.Add(new Label{Text=label,AutoSize=true,Anchor=AnchorStyles.Left});
      input.Dock=DockStyle.Fill;
      form.Controls.Add(input);
    }
    void Pair(string a,string x,string b,string y) {
      Field(a,boxes[x]=new TextBox());
      Field(b,boxes[y]=new TextBox());
    }
    void Add(Control bar,string label,Action act) {
      var b=new Button{Text=label,AutoSize=true,FlatStyle=FlatStyle.System};
      b.Click+=delegate {try {act();}catch(Exception e){MessageBox.Show(e.Message,"GNSS NTRIP");}};
      bar.Controls.Add(b);
    }
    void Fill(string name) {
      selected=name;
      var p=profiles[name];
      foreach(var field in boxes)field.Value.Text=Convert.ToString(typeof(Profile).GetField(field.Key).GetValue(p),Ntrip.Inv);
      boxes["Password"].Text=p.Password;
      mounts.Items.Clear();mounts.Text=p.Mount;
      record.Checked=p.Record;events.Checked=p.Events;probes.Checked=p.Probes;
      consent.Checked=p.Consent;
    }
    Profile Read() {
      var p=new Profile();
      foreach(var field in boxes) {
        var property=typeof(Profile).GetField(field.Key);
        string value=field.Key=="Password"?field.Value.Text:field.Value.Text.Trim();
        try {property.SetValue(p,Convert.ChangeType(value,property.FieldType,Ntrip.Inv));}
        catch(FormatException){throw new Exception("Invalid "+field.Key+". Use a decimal point.");}
      }
      p.Mount=mounts.Text.Trim();
      p.Record=record.Checked;p.Events=events.Checked;p.Probes=probes.Checked;p.Consent=consent.Checked;
      return p;
    }
    void CheckCaster(bool list) {
      var p=Read();
      p.Consent=true;p.User=p.Password="";p.Mount="public";
      p.Validate();
      ThreadPool.QueueUserWorkItem(delegate {
        string result;string[] items=null;
        try {
          if(list) {items=Ntrip.Table(p);result=items.Length+" public mountpoints found.";}
          else {using(var c=new TcpClient())Ntrip.Connect(c,p);result="Caster port is reachable.";}
        } catch(Exception e){result=e.Message;}
        if(!IsDisposed&&IsHandleCreated)BeginInvoke((Action)delegate {
          if(items!=null && boxes["Host"].Text==p.Host && boxes["Port"].Text==p.Port.ToString()) {
            mounts.Items.Clear();mounts.Items.AddRange(items);
          }
          MessageBox.Show(result,"Caster check");
        });
      });
    }
    void Forget() {
      if(Run.Running)throw new Exception("Stop monitoring first.");
      if(!profiles.ContainsKey(names.Text))return;
      if(MessageBox.Show("Remove this saved profile and its login? Recordings are retained.","Forget profile",MessageBoxButtons.YesNo)!=DialogResult.Yes)return;
      profiles.Remove(names.Text);
      if(profiles.Count==0)profiles["Default"]=new Profile();
      Files.Store(file,profiles);
      names.Items.Clear();names.Items.AddRange(profiles.Keys.ToArray());names.SelectedIndex=0;
      Run=new MonitorRun(profiles[selected]);
    }
    void SaveProfile(bool start) {
      string name=names.Text.Trim();
      if(name.Length<1||name.Length>60)throw new Exception("Use a profile name of 1–60 characters.");
      var p=Read();p.Validate();
      if(Run.Running)throw new Exception("Stop the active stream before applying a profile.");
      var updated=new Dictionary<string,Profile>(profiles);
      updated[name]=p;
      Files.Store(file,updated);
      profiles=updated;selected=name;
      if(!names.Items.Contains(name))names.Items.Add(name);
      Run=new MonitorRun(p);
      if(start) Run.Start();
      else MessageBox.Show("Profile saved. It is now active for the extension.","GNSS NTRIP");
    }
    void OpenFiles(){ Process.Start("explorer.exe","\""+Run.Store.Folder+"\""); }
    public void Reveal(){Show();WindowState=FormWindowState.Normal;Activate();}
    public object Command(Command q) {
      switch(q.action) {
        case "settings": Reveal();break;
        case "position":
          if(!(Math.Abs(q.lat)<=90&&Math.Abs(q.lon)<=180))throw new Exception("Invalid coordinates.");
          Reveal();
          boxes["Lat"].Text=q.lat.ToString("F7",Ntrip.Inv);
          boxes["Lon"].Text=q.lon.ToString("F7",Ntrip.Inv);
          consent.Checked=false;
          break;
        case "start": if(!Run.Running){Run=new MonitorRun(Run.P);Run.Start();}break;
        case "stop":Run.Stop();break;
        case "sample":lock(Run.Gate)return new{message=Run.Store.Sample()};
        case "files": OpenFiles();break;
        case "read":break;
        default:throw new Exception("Unsupported command.");
      }
      return Run.Snapshot(q.from,q.until);
    }
  }
}
