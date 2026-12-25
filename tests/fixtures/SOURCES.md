# Test fixture sources

Every current fixture is synthetic. Pictures are generated at run time and written to a temp folder;
no photograph, camera file or delivery is stored in this repository.

| Fixture | Source |
| :--- | :--- |
| `generated-images.ts` | Seeded colour-block pictures, generated with `sharp` |
| `helpers.ts` | Flat colours, seeded plates and minimal containers, generated in code |
| `metadata-fixtures.ts` | Hand-written metadata records |
| `name-key-collision/clean-plan-before.json` | Recorded planner output, no pictures |
| `../import/synthetic-deliveries.ts` | Generated deliveries built from the pictures above |

## Rules for adding a fixture

1. Generate it if you can.
2. A picture of an artwork taken from the internet must be in the public domain or under a Creative
   Commons licence. Add a row to the table below, with the source URL and the licence, in the same
   commit.
3. Never use a photograph from a real delivery, whoever took it and whatever it is renamed to.

| File | Work and author | Source URL | Licence |
| :--- | :--- | :--- | :--- |
| none | | | |

## Tests that read your own files

These run only when you set the variable, and never fall back to a folder on your machine.

| Variable | Used by |
| :--- | :--- |
| `TEKA_DELIVERIES_ROOT` | `tests/import/real-delivery.test.ts` |
| `TEKA_HEIC_FIXTURE` | `tests/ingest/door-conversion.test.ts`, `tests/ingest/real-heic-roundtrip.test.ts` |
| `TEKA_RAW_CORPUS` | `tests/imaging/raw-preview-selection.test.ts` |
