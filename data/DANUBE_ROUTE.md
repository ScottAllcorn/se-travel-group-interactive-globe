# Danube Route Geometry

The sample cruise path is the OpenStreetMap Danube main-stream centerline from Budapest upstream to Regensburg. The globe draws the coordinates stored on the sample trip in D1. The GeoJSON files in this folder are the build outputs for that same line.

## Source

- Dataset: OpenStreetMap, waterway relation 89652, `Danube` / `Donau` / `Duna`
- Relation tags: `type=waterway`, `waterway=river`
- Members used: ways with role `main_stream` only
- Access: Overpass API
- Endpoint used for this build: `https://maps.mail.ru/osm/tools/overpass/api/interpreter`
- OSM base timestamp: `2026-12-30T04:19:19Z`
- Retrieved: 30 December 2026

Overpass query:

```
[out:json][timeout:180];
rel(89652);
way(r:"main_stream")(47.30,11.70,49.20,19.30);
out geom tags;
```

The query returned 211 main-stream ways and 3,421 vertices. Those ways form one connected chain with no forks.

## License

© OpenStreetMap contributors. OpenStreetMap data is available under the Open Database License (ODbL): https://www.openstreetmap.org/copyright

## Channel choices

The `main_stream` members are the mapped main channel. Side arms and canals that are not `main_stream` were left out, including the Donaukanal, the Neue Donau, the Szentendrei-Duna, the Mosoni-Duna, and other named side arms.

Through Budapest the line follows the main Duna beside Margaret Island. Through Vienna it follows the Donau. At Szentendre it follows the main Danube east of Szentendre Island; Szentendre town itself sits on the Szentendrei-Duna side arm, about 3 km west of that main channel.

Between river kilometres 1850.2 and 1811, large ships do not use the old Danube. The Hungarian Danube navigation chart states that this stretch is not used for navigation and that the fairway runs through the Gabčíkovo locks. The relation marks that navigable bypass as `main_stream`, including ways tagged `waterway=canal` and named Dunaj or Gabčíkovo canal. The rebuilt route follows that fairway.

Sources for the Gabčíkovo fairway:

- Hungarian Danube navigation chart, 1560.6–1433.2 fkm: https://www.lodoupodunaji.sk/doc/map/hu_mapa_dunaja_1558_1433.pdf
- Gabčíkovo waterworks description: the bypass canal serves as the navigation canal, and navigation no longer uses the main river over about 40 km. https://www.gabcikovo.gov.sk/old.gabcikovo.gov.sk/doc/present/gab_monit_en_text.pdf

## Processing

1. Downloaded relation 89652 `main_stream` ways in the Budapest–Regensburg bounding box.
2. Stitched the ways in order from the downstream end south of Budapest, then clipped the chain from the Budapest port snap to the Regensburg port snap. The clipped line runs upstream.
3. Kept every OpenStreetMap vertex on the clipped line. That full-detail line has 2,721 points and is about 720 km long.
4. Also wrote a Douglas–Peucker simplification with a 25 m tolerance. That overview line has 1,001 points and stays within 25 m of the full line.
5. Stored the full-detail line on the sample trip, because 2,721 points is small enough for the trip payload and close zoom needs the mapped vertices. The globe draws those vertices directly, without a spline that could leave the channel.
6. Snapped each port flag to the nearest point on that centerline:
   - Budapest `19.042168, 47.505601`
   - Vienna `16.384424, 48.247140`
   - Krems `15.615260, 48.402995`
   - Passau `13.428576, 48.575719`
   - Regensburg `12.118149, 49.019707`
7. Re-derived the scenic extents on the same line:
   - Danube Bend: Szentendre reach to Esztergom, passing Visegrád. 105 points.
   - Wachau Valley: Krems to Melk. 173 points.
8. Placed the scenic flags on the river inside those stretches:
   - Danube Bend `18.966787, 47.791596`
   - Wachau Valley `15.418883, 48.361482`

Files:

- `data/danube-budapest-regensburg-detail.geojson` — full-detail clipped centerline
- `data/danube-budapest-regensburg.geojson` — 25 m simplified centerline
- `scripts/build-danube-route.py` — stitch, clip, simplify, and snap

The close-zoom regional river overlay uses this same OpenStreetMap centerline between Budapest and Regensburg. Past each cruise end, the pale river follows a short OpenStreetMap main-stream extension from the same relation, retrieved 30 December 2026 with OSM base timestamp `2026-12-30T06:55:31Z`, and then joins the Natural Earth river. The extension query used the bounding box `(47.20,11.40,49.30,19.40)`.

## Runtime

The globe does not load these GeoJSON files. The authenticated trips API returns the full-detail coordinates stored on the sample trip. Re-running `sql/seed-sample-danube.sql` replaces that trip with the current route, stops, and scenic segments.
