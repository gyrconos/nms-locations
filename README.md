# nms-locations
A repository for interesting locations in No Man's Sky, formatted for import into NMS Galaxy Map.


## Published files

Every push to `main` validates the collections and publishes them on GitHub Pages, with the same paths as under `locations/`:

- Index of all collections: https://gyrconos.github.io/nms-locations/index.json
- A collection: https://gyrconos.github.io/nms-locations/communities/nms-communities.json

`index.json` lists each collection with its `url`, `title`, `description`, `category` (its folder), `pointCount`, point `types`, `galaxies`, last `updated` time and `sha256`, so tools can choose and cache collections without downloading each one. Collections in `test/` are test data.

## Adding a collection

Put a `.json` file in a folder under `locations/`. It must follow the [NMS POI collection schema](https://nmsgalaxymap.com/schema/poi-collection.schema.json); add `"$schema": "https://nmsgalaxymap.com/schema/poi-collection.schema.json"` at the top for editor help.

```
npm install
npm run check     # validate all collections
npm run build     # build _site/ locally, as GitHub Actions does
```

`schema/` holds a copy of the POI schema so builds don't depend on nmsgalaxymap.com being up; refresh it with `npm run update-schema`.
