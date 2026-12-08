# Roadmap: stand → OSS geo-core → Cadastre-Control
1. Finish cadastre-map stand, including full Overture regional snapshot, GAR import, permitted housing-registry data, operator registry, geometry correction and reproducible deployment. External data access failures are reported, not replaced with fixtures.
2. Separate OSS Rust geo-core. Freeze geometry fixtures, version algorithm and policy, benchmark native and WASM. No rewrite of the stand until parity.
3. Evaluate integration into existing Cadastre-Control roof detector MVP separately. Do not modify the MVP during steps 1–2.

## Evidence isolation
- cadastral: EGRN/NSPD registered geometries, snapshot/availability tracked;
- cartographic: OSM/Overture, with provider provenance (Overture may derive from OSM or imagery);
- observation: ML roof detections, image acquisition date, sensor/georeferencing and model version/confidence.

For detection of differences compare raw cadastral geometries directly to independently observed roofs; cartographic layers are optional corroboration, never injected into the cadastral baseline. Roof outline may differ from wall footprint, imagery dates and alignment matter, and absent/failed source is not proof of unregistered construction. Shared core performs geometry, candidate ranking and diagnostics; policy controls which source categories can be paired. No automatic legal conclusion. Review original MVP code and evaluate on labeled data before integration.

## Release gate
Software release candidate 1.0.0-rc.3: CI, browser, Docker and real Overture regional index/API validation. Stable 1.0.0 additionally requires actual GAR and housing data imports and permitted NSPD connectivity on target deployment. Keep source availability and software version separate. No geo-core or MVP integration changes in this phase.

The agreed software scope is frozen; external acceptance is tracked in issue #14. RC3 packages all merged operational and source-availability fixes. No new features or changes to the separate projects are required for this gate.

2026-12-08: actual official GAR and licensed housing snapshots acquired and installed; combined independent reference and three-index acceptance is tracked in PR #17 / issue #14. NSPD target availability remains independent and cannot be inferred from local indexes.

RC4 release workflow rechecks all three actual indexes and publishes the checksum manifest and cross-source counts. Issue #14 remains open until live target acceptance passes. The software scope remains frozen.
