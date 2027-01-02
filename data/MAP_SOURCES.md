# Map Data Sources

The globe draws vector outlines for coastlines, borders, rivers, and the cruise route. Close zoom fades in Esri World Imagery underneath those vectors. The browser requests tiles from the Worker proxy; the Esri key stays on the server.

## World detail, zoomed out

- Dataset: Natural Earth 1:110m Admin 0 Countries
- Dataset: Natural Earth 1:110m Rivers + Lake Centerlines
- Source GeoJSON:
  - https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_110m_admin_0_countries.geojson
  - https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_110m_rivers_lake_centerlines.geojson
- Files in this repo: `data/countries-110m.geojson`, `data/rivers-110m.json`
- Use: world coastlines, borders, and rivers on the starting world view

## Mid detail

- Dataset: Natural Earth 1:50m Admin 0 Countries
- Dataset: Natural Earth 1:50m Rivers + Lake Centerlines, scalerank 4 and below
- Source GeoJSON:
  - https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_50m_admin_0_countries.geojson
  - https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_50m_rivers_lake_centerlines.geojson
- Files in this repo: `data/countries-50m.geojson`, `data/rivers-50m.json`
- Use: coastlines, borders, and rivers after the camera leaves the world view and before the close regional tile. River segments within about 0.22 degrees of the stored cruise route are omitted so the OpenStreetMap centerline stays the drawn Danube.

## High detail, zoomed in

- Dataset: Natural Earth 1:10m Coastline
- Dataset: Natural Earth 1:10m Admin 0 Boundary Lines, land
- Dataset: Natural Earth 1:10m Rivers + Lake Centerlines, Danube / Donau / Soroksári Duna, with the Budapest–Regensburg cruise stretch replaced by the OpenStreetMap Danube main-stream centerline
- Source GeoJSON:
  - https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_10m_coastline.geojson
  - https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_10m_admin_0_boundary_lines_land.geojson
  - https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_10m_rivers_lake_centerlines.geojson
- File in this repo: `data/central-europe-10m.json`
- Clip: longitude 7 to 24, latitude 43.5 to 52.5, with a small edge pad so lines continue across the tile boundary
- Use: lazy-loaded when the camera zooms in on the cruise region. The full 10m coastline, boundary, and river files are not shipped.

## Country labels

- Dataset: Natural Earth 1:10m Admin 0 Countries
- Source GeoJSON: https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_10m_admin_0_countries.geojson
- File in this repo: `data/countries-10m.json`
- Processing: named country polygons, simplified for runtime lookup and kept in longitude/latitude
- Use: the signed-in globe intersects each trip route and its stop coordinates with these polygons, then places a country label for every country the trip passes through. Nothing is hard-coded per trip.
- Anchor: each label uses one fixed point, the pole of inaccessibility of that country's largest polygon. The point is computed once from the country shape. It stays at that longitude and latitude as the view changes. If the label would overlap a flag, a stop label, the route, or the page chrome, it fades out and fades back in when the overlap clears.

## Cruise route

- Dataset: OpenStreetMap relation 89652, Danube / Donau / Duna, `main_stream` centerline from Budapest to Regensburg
- License: © OpenStreetMap contributors, ODbL
- Notes: `data/DANUBE_ROUTE.md`

## Cruise landings

Port flags sit on the OpenStreetMap main-stream centerline nearest the cruise landing. The landing itself is on the bank.

- Budapest: MAHART International Pier 1, about 47.49056 N, 19.05126 E. https://www.mahartports.hu/en/mahart-ports/budapest. OpenStreetMap pier way 375465302 is at 47.4906232 N, 19.0512252 E.
- Vienna: river-cruise landing at Handelskai / Reichsbrücke, Handelskai 265. https://ddsg-blue-danube.at/en/landing-stages/. City of Vienna landing layer, Anlegestelle Reichsbrücke, 48.2256399 N, 16.40675023 E. OpenStreetMap ferry terminal node 11970217469, Handelskai Pontoon 5, is at 48.2257222 N, 16.4064091 E.
- Krems: Donau Schiffsstation Krems Nr 39, left bank, river km 2002.9–2003.1, a 24 m pontoon used by cabin ships. https://www.donaustationen.at/fileadmin/user_upload/Liste__Donaustationen.pdf and https://www.donaustationen.at/fileadmin/user_upload/Benutzungsbedingungen_2026_25.03.26_HOMEPAGE.pdf. OpenStreetMap pier way 683148001 is at 48.400746 N, 15.5810539 E.
- Passau: cruise berths A13 and A14 on Fritz-Schäffer-Promenade, Danube km 2226.427–2226.730. https://www.stadtwerke-passau.de/hafen and https://tourism.passau.de/media/6289/quays-passau-for-groups.pdf. OpenStreetMap pier node 13284008096, berth A14, is at 48.5762184 N, 13.4599576 E.
- Regensburg: bayernhafen Donaulände cruise berths, Danube km 2379–2378. https://www.bayernhafen.de/leistungen/cruise-service/. OpenStreetMap way 21632213 is at 49.0200405 N, 12.1042109 E.
- Melk, used only as the Wachau scenic end: OpenStreetMap pier way 601409918, Donau Station 10, is at 48.2322087 N, 15.3310854 E. That station sits on the Melk arm, so the scenic line ends on the main-stream centerline nearest it.

Bratislava is not a stop on this sample.

## Satellite preview

- Dataset: Esri World Imagery
- Tile endpoint: `https://ibasemaps-api.arcgis.com/arcgis/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}`
- The browser loads tiles directly from Esri. The Worker does not proxy or cache them.
- The preview is off by default and is available only to signed-in admins.
- Imagery fades in when the view spans under about 250 km and is fully visible at or below 150 km. Tiles load only for the visible area, at most 36 at a time, with concurrency 4.
- Credit shown while imagery is visible: Powered by Esri | Esri, Vantor, Earthstar Geographics, and the GIS User Community

## License

Natural Earth raster and vector map data are in the public domain.

OpenStreetMap data is © OpenStreetMap contributors and available under the Open Database License.

https://www.naturalearthdata.com/about/terms-of-use/

Suggested citation: Made with Natural Earth. Free vector and raster map data @ naturalearthdata.com.

## Rendering

Outlines, the Danube, and the cruise route are drawn as screen-space lines with a constant pixel width. Coastlines, borders, and rivers stay about 0.9 CSS px. The globe starts on 110m world outlines and rivers, swaps to 50m coastlines, borders, and rivers as the camera comes closer, and swaps to the 10m regional tile on the cruise view. The cruise stretch itself is the OpenStreetMap centerline. On that close view, the cruise stretch is drawn by the route itself. Natural Earth river segments within about 0.28 degrees of that stretch or of the OpenStreetMap extensions past Budapest and Regensburg are omitted at every zoom, including rivers that only run beside an extension. Natural Earth boundary segments within about 0.16 degrees of the same OpenStreetMap centerline are omitted as well, because those borders follow the Danube and otherwise read as a second pale line beside the route. The Natural Earth river resumes beyond those extensions. The `imagery-layer` group fades in Esri World Imagery as the view span drops through about 300 km and reaches full opacity at about 150 km, while the vector outlines, river, route, flags, and labels stay on top. Esri and OpenStreetMap credits stay visible whenever the imagery shows.
