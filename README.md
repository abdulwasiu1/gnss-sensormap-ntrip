# GNSS SensorMap and NTRIP

SensorMap reads station data from a Trimble Pivot SensorMap page. The optional Windows companion checks a correction stream from a rover's point of view. A station can appear healthy on a map while a rover receives no observations. The two checks are independent.

[Downloads](https://github.com/abdulwasiu1/gnss-sensormap-ntrip/releases/latest) · [Release notes](RELEASE.md) · [Data and permissions](PRIVACY.md)

## Try the dashboard

1. Extract the **Unpacked** ZIP. Open `chrome://extensions`, enable Developer mode and choose **Load unpacked**. Select the folder that directly contains `manifest.json`.
2. Open the extension, select **NTRIP correction quality**, then **Explore sample data**. The sample runs entirely in the browser.
3. Select **24 h**. Click the time under **Longest interruption** to see five minutes around the first failed second. The sample includes a separate gap when no data was recorded.

The **WebStore** ZIP is for updating the existing listing. Its extension ID comes from Chrome. For local testing, use the **Unpacked** ZIP, which includes the matching public key.

## Check a live stream

The companion runs on 64-bit Windows 10 or 11 with .NET Framework 4.8. It needs no Python or Node installation. Use a dedicated account authorized by your network operator. Plain TCP allows anyone able to inspect the connection to read the login and test position. Use only on approved, protected networks. A caster that requires TLS or an initial GGA in the request header is incompatible.

1. Check the installer's SHA-256 against the published checksums. The installer is unsigned. Follow your organisation's software policy.
2. Run `GNSS-NTRIP-Companion-Setup.exe` and open **GNSS NTRIP Companion** from Start. Setup is per Windows user.
3. Enter your caster and port. **Test TCP** checks the port. **List mounts** requests the public sourcetable without your login. You can also type the mountpoint.
4. Enter the login format your operator requires. Leave both fields empty for a public stream. Set the test position and review the plain TCP warning. The default coordinates are an example in Riyadh.
5. Select **Save & start**. To keep the process running while Chrome is closed, minimize the companion to the system tray. Choose **Exit** to stop it. It does not run while the PC is asleep or start automatically at sign-in.
6. Open **NTRIP** in SensorMap and click **Connect companion**. Approve the optional native messaging permission. The dashboard reads the active Windows profile. Chrome does not open a second connection to the caster.

To use the map for a position, right-click a location and select **Use as NTRIP test position**. Connect the companion and choose **Review position in Windows**. Stop any existing stream, verify the coordinates and save the profile. Selecting a point alone sends nothing to the caster.

Type a different profile name to save another configuration. Selecting a saved profile loads it into the editor. **Save profile** applies it to the dashboard. Only one correction stream runs at once. Independent port and public table checks are optional.

## Reading the results

- **401** means the caster answered and rejected authentication. Verify the login format and account. A 403 can indicate a subscription or session limit. Both stop retries.
- **HTTP 200** permits the first GGA. The companion sends it immediately after reading the response headers and repeats it on that socket. A marker records a successful write. It does not prove the caster used that position.
- **Valid RTCM** counts frames with a passing CRC-24Q. Reference coordinates alone do not count as observations. The observation timer advances when a supported observation epoch changes.
- **GPS epoch lag** uses GPS observation epochs, the configured GPS–UTC offset and the Windows clock. An inaccurate PC clock can invalidate this reading.
- **Reference offset** is the horizontal component of the separation from the test point to a reported 1005 or 1006 reference. A distant physical base can be normal. Station IDs need a network-specific lookup before they can identify a site.
- **Availability** is the fraction of monitored seconds marked streaming. **Coverage** is monitored seconds divided by all seconds in the window. The longest interruption counts adjacent offline or stalled seconds within that window. Its start is the first recorded failed second, with one-second resolution. A missing row breaks the interval.
- **Expected IDs** takes a comma-separated list such as `1074,1084`. Choose a timeout longer than the normal transmission interval. An alert applies to the current run.

## Local files

**Recording folder** opens the current source and position directory. Quality rows use UTC and include byte counts, frame counts, CRC failures, GPS lag, observation gap, state, observation count and GGA count. The plotted history covers the last 24 hours. The Windows app creates a daily CSV for a completed UTC day when monitoring crosses midnight or when the profile is next loaded the following day.

Hourly recording and interruption capture are disabled by default. Both write validated RTCM 3 frames. Interruption files include up to 30 seconds before the first failed check (limited to 4 MiB) and 30 seconds after recovery. The retention setting applies to automatic files in the active recording folder. Cleanup runs when that folder opens and about hourly during monitoring. Manual samples and daily reports are kept. At 600 B/s, a full day is about 52 MB before any extra event files.

To uninstall, exit the companion, run the installer again and select **No** when offered repair or removal. Saved profiles and data stay under `%LOCALAPPDATA%\GNSS SensorMap\Data`. **Forget profile** removes the selected login. Delete retained data separately if needed.

## Build and test

Use PowerShell on Windows with .NET Framework 4.8, Node.js 22 or newer, Git and Python 3.10 or newer.

```powershell
.\tests\test.ps1
python package.py
```

The tests run a loopback caster with dummy data. They do not require a live subscription. The Windows build uses the framework compiler. The app and installer are in `build` and `downloads` respectively. Packaging verifies the two extension ZIPs and writes `SHA256SUMS.txt`.

To check a release locally, run `git init --bare ..\release-check.git` once, then `.\publish.ps1 -LocalMirror ..\release-check.git`. This runs the tests, packages both builds, imports a Git bundle into the local mirror, checks its objects and compares the commit IDs.

The maintainer's `publish.ps1` uses GitHub CLI and Git to publish a clean main branch and attach the tested files to the release. The default target is `abdulwasiu1/gnss-sensormap-ntrip`. Use `-CreateRepository` only on the first run if that repository does not exist. There is no force push.

See [bundled software and data](extension/THIRD-PARTY.md) for the map libraries, fonts and attribution.
