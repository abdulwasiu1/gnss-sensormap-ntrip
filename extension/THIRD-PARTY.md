# Bundled software and data

The local Leaflet 1.9.4 and Leaflet.draw 1.0.4 source distributions carry their license texts in lib/leaflet/LICENSE and lib/leaflet-draw/LICENSE. Font licenses are in fonts/. DEPENDENCIES.json lists GIS and map dependencies, versions and licenses.

The MapLibre GL 6.18.0 module uses the packaged module worker directly. This extension build removes cross-origin worker fallbacks and disables loading additional worker scripts. Vector map styles, imagery, tiles and glyphs remain data resources. Attribution is shown on the map for OpenFreeMap, OpenMapTiles, OpenStreetMap contributors and NASA GIBS as applicable.

Printed country boundaries are public-domain Natural Earth data. The viewer draws the atlas, local layers, symbols and text in viewer/map-snapshot.js. Map PDF pages are written locally using viewer/map-pdf.js and browser compression.
