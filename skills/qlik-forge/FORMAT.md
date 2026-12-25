# File format of downloaded Qlik apps

Qlik Forge writes this file. `qlik-forge agents init` replaces it.

A file you write should look the same as if Qlik Forge had downloaded it. Then git diffs show only real changes, and Qlik Cloud accepts the file. The best template is always a similar item in the same app: copy it and change what differs.

## Rules for every JSON file

- UTF-8 without a byte order mark, two spaces of indentation, and a newline at the end. `qlik-forge format` does the indentation and the newline.
- Keep properties that you do not recognize, and keep the order of properties and list entries.
- Never change a `qId` of something that exists. Qlik Cloud would treat it as a new item, and the old one would stay.
- Give a new item a `qId` that nothing else in the app has, such as a random UUID.
- Leave out `createdDate`, `modifiedDate`, `publishTime`, and other timestamps. Downloads remove them.
- A build adds and updates items. It never deletes. To delete something, a person also has to delete it in Qlik Cloud.

## Measures: `apps/<App>/src/measures.json`

A list with one entry for each master measure.

```json
[
  {
    "qInfo": {
      "qId": "3f0c2b1e-8a55-4c0e-9d53-6f1f6c1b7a10",
      "qType": "measure"
    },
    "qMeasure": {
      "qLabel": "Total sales",
      "qDef": "Sum(Sales)"
    },
    "qMetaDef": {
      "title": "Total sales",
      "description": "Sum of the sales amount",
      "tags": []
    }
  }
]
```

`qDef` is the expression. Set the name in both `qMetaDef.title` and `qMeasure.qLabel`. Always write a description.

## Dimensions: `apps/<App>/src/dimensions.json`

A list with one entry for each master dimension.

```json
[
  {
    "qInfo": {
      "qId": "b7a4d0c2-51f7-4c6a-8d0b-2f4b1c9e7d21",
      "qType": "dimension"
    },
    "qDim": {
      "qGrouping": "N",
      "qFieldDefs": [
        "Region"
      ],
      "qFieldLabels": [
        "Region"
      ]
    },
    "qMetaDef": {
      "title": "Region",
      "description": "Sales region",
      "tags": []
    }
  }
]
```

`qGrouping` is `N` for a single field and `H` for a drill-down with several fields in `qFieldDefs`. A calculated dimension starts with `=`.

## Sheets and other objects: `apps/<App>/src/objects/*.json`

One file for each sheet, master visualization, or other object. Downloads name the file `<type>-<visualization>-<title>-<id>.json` in lowercase, with a hyphen in place of spaces and punctuation. Name a new file like the ones next to it. Do not rename a file when only a title changes, because the next download does that.

An object with other objects inside it, such as a sheet with charts, has this shape:

```json
{
  "qProperty": {
    "qInfo": {
      "qId": "sheet-id",
      "qType": "sheet"
    },
    "qMetaDef": {
      "title": "Overview",
      "description": ""
    },
    "columns": 24,
    "rows": 12,
    "cells": [
      {
        "name": "chart-id",
        "type": "barchart",
        "col": 0,
        "row": 0,
        "colspan": 12,
        "rowspan": 6
      }
    ]
  },
  "qChildren": [
    {
      "qProperty": {
        "qInfo": {
          "qId": "chart-id",
          "qType": "barchart"
        }
      }
    }
  ]
}
```

The example leaves out most properties. A real chart needs many more, so copy a chart of the same type from the app.

- `cells` places each chart on the sheet. `name` in a cell is the `qId` of a chart in `qChildren`, and the two `type` values match. Add, move, or remove a chart in both places.
- Cells must stay inside `columns` and `rows`, and must not overlap.
- An object without other objects inside it has its properties at the top level, without `qProperty` and `qChildren`.
- Charts hold their data in `qHyperCubeDef`, with `qDimensions` and `qMeasures`.
- To use a master item, set `qLibraryId` to its `qId` from `measures.json` or `dimensions.json`. Prefer this to repeating an expression. Without a master item, `qLibraryId` is empty and `qDef` holds the field or expression.
- `qExtendsId` is the `qId` of the master visualization that a chart comes from.

## Load script: `qlik cloud/<App>.app.qvs`

- UTF-8 text with the same file name as the download. The name connects the script to the app.
- Each tab starts with a line `///$tab <Tab name>`. Keep these lines and the order of the tabs.
- Refer to data connections by name, as in `LIB CONNECT TO 'Name'` and `[lib://Name/file.qvd]`. Never write a password or key in the script.
- Never put a script or variables file under `apps/<App>/src/`. A build stops if it finds one.

## Files to leave alone

- `config.yml`, `connections.yml`, and `app-properties.json` in `src/` are only for reading. A build never sends them.
- Qlik Forge maintains `.qlik-forge/`. A person may change the publish and deploy settings in `manifest.json`.
- `resource-map.json` belongs to the Qlik extension for VS Code.
