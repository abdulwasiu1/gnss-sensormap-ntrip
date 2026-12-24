# SensorMap data and permissions

SensorMap reads supported map pages when you enable capture. It keeps station snapshots, imported layers and choices in browser storage. Map views may request imagery, tiles, glyphs and styles from the providers identified in the viewer. Those providers can see normal web request information, including the requested map area. A blank basemap is available.

The extension uses storage and unlimitedStorage for local datasets, activeTab and scripting for page capture, and optional HTTP and HTTPS site access for matching maps. NTRIP uses optional nativeMessaging access. Selecting a test position stores it temporarily in the extension session until the NTRIP tab reads it. Sending it to Windows requires a separate click.

The Windows app connects directly to the caster configured by the user. NTRIP 2 runs over unencrypted TCP. The caster can receive the login, mountpoint, IP address and GGA coordinates. Anyone able to inspect that connection can see these values. A public sourcetable check sends no credentials. The Windows app requires confirmation before streaming.

Saved profiles use Windows current-user data protection. The native bridge returns measurements, status, caster and mountpoint names and station IDs to the extension. It does not return passwords or GGA sentences. Local quality reports, RTCM files and exports are ordinary files. RTCM can contain reference positions. Limit access to those files and share them only when authorized.

The companion does not send monitoring data to the developer. Download and support links point to GitHub. The store listing and local test builds use separate fixed extension IDs. Only those IDs are listed in the Chrome host registration. The dashboard does not start a public HTTP server.

Use **Forget profile** to remove a saved login. Uninstalling the Windows component keeps the data directory. Remove any remaining files you no longer need. Removing the Chrome extension clears its own local storage. Exports saved elsewhere remain on disk.

Report problems through the [issue tracker](https://github.com/abdulwasiu1/gnss-sensormap-ntrip/issues). Do not post passwords, private addresses, raw recordings or precise test locations.
