# Danube Route Geometry

The sample cruise path in `data/danube-budapest-regensburg.geojson` is a clipped and joined centerline of the Danube from Budapest to Regensburg. The route runs upstream.

## Source

- Dataset: Natural Earth 1:10m Physical Vectors, Rivers + Lake Centerlines
- Download: https://www.naturalearthdata.com/downloads/10m-physical-vectors/10m-rivers-lake-centerlines/
- GeoJSON used for this clip: https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_10m_rivers_lake_centerlines.geojson
- Features used: `Danube` and `Donau` / `Danube` river centerlines

## License

Natural Earth raster and vector map data are in the public domain. See https://www.naturalearthdata.com/about/terms-of-use/.

Suggested citation: Made with Natural Earth. Free vector and raster map data @ naturalearthdata.com.

## Processing

1. Selected the Natural Earth Danube and Donau centerlines that cover Budapest through Regensburg.
2. Joined those lines at their shared endpoints.
3. Oriented the path upstream, from the Budapest snap point to the Regensburg snap point.
4. Kept the original Natural Earth vertices. The path has 260 points, which is small enough to store on the trip row and draw on the globe.
5. Scenic overlays use real geography on that same path:
   - Danube Bend: from the Szentendre reach north of Budapest through the Esztergom bend.
   - Wachau Valley: from the Krems reach to the Melk reach, matching the UNESCO Wachau Cultural Landscape between Melk and Krems.

The globe does not load this GeoJSON file. The same coordinates are stored on the sample trip in D1 and returned by the authenticated trips API.
