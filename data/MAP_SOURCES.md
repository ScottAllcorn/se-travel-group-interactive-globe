# Map Data Sources

The globe draws vector outlines for coastlines, borders, rivers, and the cruise route. Close zoom fades in Esri World Imagery underneath those vectors. The browser requests tiles from the Worker proxy; the Esri key stays on the server.

## Low detail, zoomed out

- Dataset: Natural Earth 1:50m Admin 0 Countries
- File in this repo: `data/countries-50m.geojson`
- Use: world country outlines while the camera is zoomed out

## High detail, zoomed in

- Dataset: Natural Earth 1:10m Coastline
- Dataset: Natural Earth 1:10m Admin 0 Boundary Lines, land
- Dataset: Natural Earth 1:10m Rivers + Lake Centerlines, Danube / Donau / Soroksári Duna, with the Budapest–Regensburg cruise stretch replaced by the OpenStreetMap Danube main-stream centerline
- Source GeoJSON:
  - https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_10m_coastline.geojson
  - https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_10m_admin_0_boundary_lines_land.geojson
  - https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_10m_rivers_lake_centerlines.geojson
- File in this repo: `data/danube-region-10m.json`
- Clip: longitude 7 to 24, latitude 43.5 to 52.5, with a small edge pad so lines continue across the tile boundary
- Use: lazy-loaded when the camera zooms in on the cruise region. The full 10m coastline, boundary, and river files are not shipped.

## Country labels

- Dataset: Natural Earth 1:10m Admin 0 Countries
- Source GeoJSON: https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_10m_admin_0_countries.geojson
- File in this repo: `data/countries-10m.json`
- Processing: named country polygons, simplified for runtime lookup and kept in longitude/latitude
- Use: the signed-in globe intersects each trip route and its stop coordinates with these polygons, then places a country label for every country the trip passes through. Nothing is hard-coded per trip.

## Cruise route

- Dataset: OpenStreetMap relation 89652, Danube / Donau / Duna, `main_stream` centerline from Budapest to Regensburg
- License: © OpenStreetMap contributors, ODbL
- Notes: `data/DANUBE_ROUTE.md`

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

Outlines, the Danube, and the cruise route are drawn as screen-space lines with a constant pixel width. When the camera is close, the globe switches from the 50m world outlines to the 10m regional tile. On that close view, the cruise stretch is drawn by the route itself. Natural Earth river segments within about 0.28 degrees of that stretch or of the OpenStreetMap extensions past Budapest and Regensburg are omitted at every zoom, including rivers that only run beside an extension. Natural Earth boundary segments within about 0.16 degrees of the same OpenStreetMap centerline are omitted as well, because those borders follow the Danube and otherwise read as a second pale line beside the route. The Natural Earth river resumes beyond those extensions. The `imagery-layer` group fades in Esri World Imagery as the view span drops through about 300 km and reaches full opacity at about 150 km, while the vector outlines, river, route, flags, and labels stay on top. Esri and OpenStreetMap credits stay visible whenever the imagery shows.
