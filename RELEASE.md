SensorMap 0.8.0 adds a correction-quality page and a map picker for the test position. The sample dashboard works without installing the Windows companion.

The companion uses NTRIP 2 over plain TCP. It sends the first GGA after HTTP acceptance. Only use credentials on a network approved for this purpose. This release does not support TLS or NTRIP 1.

Use the Unpacked ZIP for local testing. The WebStore ZIP is for the existing Chrome listing. The optional Windows installer is unsigned. Check the published SHA-256 before running it.

Test coverage includes a local caster, simulated interruptions, message framing and dashboard calculations. Live KSA-CORS operation and Chrome Web Store approval are unverified.
