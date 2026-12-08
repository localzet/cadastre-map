# Cadastre Map 1.0.0-rc.4

Release candidate of the Rostov demo stand. This is a software release, not a complete cadastral dataset.

- Independent NSPD WMS/vector queries, OSM, Overture PMTiles and full GeoParquet index.
- Polygon IoU, bounded spatial matching, reciprocal cross-source deduplication, conflict diagnostics and GeoJSON export.
- Local/optional authenticated shared operator registry, stable UUIDs, revision history, user-drawn geometry and separate manual buildings.
- Optional GAR and housing-registry adapters; exact-identifier reference lookup; source diagnostics.
- Docker Compose deployment; static Pages frontend.
- Offline authorized cadastral GeoJSON snapshot with explicit source/date/SHA-256 and independent comparison basis; never mixed with live NSPD.
- Atomic local index installation, SQLite integrity and schema validation, previous version and coverage protection.
- Consistent registry backup and non-overwriting offline restoration with checksum verification.
- Automatic same-origin API selection and configurable Pages gateway, explicit reference-index availability and secure operator token transport.
- Live source acceptance script and machine-readable report. Actual GAR, housing and live NSPD remain external acceptance gates.

## Verified inputs
Overture release 2026-11-18.0: 6,454,544 full buildings in the regional bounding rectangle [38,45.9,44.4,50.4]. The rectangle is not the administrative boundary. SQLite integrity and RTree row counts passed. Previously verified SQLite SHA-256: `31c74c1fc074088183e3d4acf69756913513ea4af4fc239e0d7f184619e6d417` (computed in RC2 CI; not a provider signature). The RC3 workflow requires a matching digest before installation. Regional artifact: https://github.com/localzet/cadastre-map/actions/runs/47870542498/artifacts/16084021259 (expires; regenerate using the importer). Overture/OSM data licenses and attribution apply; no data included in the software archive.

## Known blockers
- Live NSPD requests from GitHub Actions timed out; no target gateway configured. Stable acceptance is blocked independently of the verified local indexes.
- NSPD live connectivity and completeness are not guaranteed; CI uses controlled responses for matching. No inferred legal registration or absence.
- Pages has no gateway or local indexes. Deploy the gateway separately to access them.
- No changes to the separate geo-core or roof-detection MVP.

See README for deployment and data acquisition.

## Actual GAR and housing data
Official GAR full XML 2026-12-08: 1,127,708 houses and 1,028,520 cadastral links. Licensed housing dataset (GIS ЖКХ / Если быть точным, CC BY 4.0, observation month August 2026, published 2026-09-17): 21,725 indexed records. All three indexes installed with pinned SHA-256 and verified together in Docker. Cross-source exact identifiers: 20,199 FIAS matches, 19,115 cadastral matches, 17,604 same-house pairs, 212 different-house conflicts. No automatic reconciliation or legal conclusions. See verified-data-manifest.json and cross-source-report.json. Data files are not included in the release archive and the linked CI artifacts expire. To complete live acceptance, run scripts/accept_target.py against the actual authorized gateway after installation.
