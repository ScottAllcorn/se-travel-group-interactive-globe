# Map Data Sources

The globe draws vector outlines only. Coastlines, borders, rivers, and the cruise route are geometry, not textures or rasters.

## Low detail, zoomed out

- Dataset: Natural Earth 1:50m Admin 0 Countries
- File in this repo: `data/countries-50m.geojson`
- Use: world country outlines while the camera is zoomed out

## High detail, zoomed in

- Dataset: Natural Earth 1:10m Coastline
- Dataset: Natural Earth 1:10m Admin 0 Boundary Lines, land
- Dataset: Natural Earth 1:10m Rivers + Lake Centerlines, Danube / Donau / Soroksári Duna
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

- Dataset: Natural Earth 1:10m Rivers + Lake Centerlines, clipped from Budapest to Regensburg
- Notes: `data/DANUBE_ROUTE.md`

## License

Natural Earth raster and vector map data are in the public domain.

https://www.naturalearthdata.com/about/terms-of-use/

Suggested citation: Made with Natural Earth. Free vector and raster map data @ naturalearthdata.com.

## Rendering

Outlines, the Danube, and the cruise route are drawn as screen-space lines with a constant pixel width. When the camera is close, the globe switches from the 50m world outlines to the 10m regional tile. An empty `imagery-layer` group sits above the globe body so a later satellite layer can be added without changing the outline pipeline.
