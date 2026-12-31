# Electrical design

An electrical design is a canvas ([canvas.md](canvas.md)) of its own kind: a single-line or multi-line diagram of a solar installation, low voltage or utility scale, drawn with typed and connected symbols. From the drawing the module computes checks, a string table, a bill of materials and a documentation pack. The rules are owner decisions 399 to 417, 565 to 570 and 582 to 608, recorded in [ADR 0016](adr/0016-canvas.md), section 10, and [ADR 0006](adr/0006-vocabulary.md), "Electrical design".

**What it is not.** The checks are arithmetic on the values somebody typed. They verify nothing and show compliance with no standard. A qualified designer checks and signs a design.

## The canvas kind (decision 401)

`Page.canvasKind` is `WHITEBOARD` or `ELECTRICAL_DESIGN`, set when the canvas is made and never changed. What each kind holds is one table (`CANVAS_KIND_SHAPES` and `CANVAS_KIND_BINDINGS` in `src/lib/pm/canvas/schema.ts`), read by the browser, a paste, the store path, a version and the private port. An electrical design holds symbols, conductors, a title block, array layouts, text, frames, work item shapes and images, and no sticky, drawn shape, connector or freehand line; a whiteboard holds no symbol. A record the kind does not hold is dropped and counted.

## The spec

`src/lib/pm/electrical/spec.ts` is the one table of what a symbol is: its group, its size, its typed fields with units and bounds, and its terminals. Both validators, tldraw's and the module's own, are made from it, so the two sides cannot differ. A field means one thing on every symbol that has it. A value out of bounds, a field of another symbol and an unknown symbol are refused. No value is needed to draw a symbol; a check that needs a missing value says "Not checked" and names it.

### The symbols

35, in the palette's groups:

- **Generator**: PV module, PV string, PV array, optimiser. **DC side**: combiner box, fuse, isolator, SPD. **Conversion**: inverter, hybrid inverter, charge controller. **Storage**: battery.
- **AC side**: circuit breaker, RCD, RCBO, contactor, changeover switch, distribution board, busbar. **Metering**: meter, current transformer, monitoring device. **Grid**: grid connection point.
- **Medium voltage** (above 1 kV, at most 52 kV): MV transformer, ring main unit, MV switchgear, MV circuit breaker, MV current transformer, protection relay, MV grid connection point.
- **Earthing**: earth electrode, earthing terminal. **Other**: generator, load, EV charger.

Each symbol declares its terminals, with a place on its outline, a system (`DC`, `AC1`, `AC3`, `PE`, `DATA`, `MV`) and a role; an inverter's inputs, a combiner box's and a board's ways follow their count, at most 64 a symbol. The drawings are the module's own (`src/components/pm/canvas/electrical/symbols.tsx`), after IEC 60617's conventions (decision 402).

### Conductors

A conductor joins two terminals, straight or in right angles, with its system, designation, cross-section, material, length and installation method. An end dragged near a terminal is bound to it and follows its symbol. A binding is kept only when it names a terminal that the symbol has, one for each end; deleting a symbol leaves the conductor with a loose end.

## The setting

Settings → Electrical design (`/admin/pm/electrical-design`), off unless a module administrator turns it on (`GET`, `PUT /pm/electrical-design-settings`; `pm_admin.view`, `pm_admin.manage`). On, "New canvas" offers a whiteboard, an electrical design or the starter. **It decides what is offered, never what a drawing keeps** (decision 411): off, a stored drawing still shows every symbol, without its tools, tables and pack, and the server refuses a new electrical design (409 `ELECTRICAL_DESIGN_OFF`).

## The starter

"Solar single-line diagram" (decision 412) opens a new electrical design with `?starter=solar-sld` in its address. While the canvas is empty, the person's own editor draws a PV string, an inverter, a distribution board, a meter and the grid connection point, joined by four conductors (`src/lib/pm/electrical/starter.ts`), as their own edit.

## The palette and the inspector

A panel beside the canvas, never over it (`src/components/pm/canvas/electrical/ElectricalPanel.tsx`), with three views: Symbols (the line style, the plan and its scale, the palette and the selected shape's values), Checks and Tables. Each value is typed with its unit and refused outside its bounds; what a check needs is marked. A reader sees the values and changes nothing.

## The equipment library

A workspace types its products' datasheet values once, on Settings → Equipment library (`/admin/pm/electrical-equipment`), and a person copies them onto a symbol, or a PV module's onto an array layout.

- **An entry** (`ElectricalEquipment`): a kind, a manufacturer, a model, the kind's values as the spec bounds them, and an encrypted remark. The names are unique in their kind, whatever the case. At most 2,000 entries. There is no shared catalogue of products.
- **Copied, not linked** (decision 413): a drawing holds the values, so a change in the library changes no drawing until a person chooses "Update from library" on the shape. The shape keeps the entry's id. Two products' values are never mixed. A deleted entry leaves what was copied from it.
- **Import**: a CSV of one kind, previewed by the parser the server uses, at most 500 rows, all or nothing; a row that names an entry replaces it.
- **Who**: `pm_pages.view` reads, `pm_admin.manage` changes. The audit names no product and no value.

## Checks

Every result is **Within limits**, **Warning** or **Not checked**, never "Pass" or "Verified" (decision 407). This notice stands above them wherever they show:

> These checks are arithmetic on the values in this drawing, to help you spot common mistakes. They are not a design verification and do not show compliance with any standard or with your network operator's requirements. A qualified designer must check the design before it is built.

They are computed in the browser from the drawing and stored nowhere (`src/lib/pm/electrical/checks/`; the same records give the same results in any order).

**From the drawing's connections**: a symbol or a required terminal that is not connected; a conductor with a loose end; a conductor on the wrong kind of terminal (DC against AC, earth against live, data against power, three-phase on single-phase, medium against low voltage); outputs joined directly; one string on two inputs; different strings on one input; and, on a multi-line drawing, polarity reversed and phase to neutral.

**Calculations** (`calculations.ts`, `catalogue.ts`). Ns is the modules in series, Np the strings in parallel:

| Check | What is computed | Against | Basis |
|---|---|---|---|
| String voltage, the inverter's | Ns × Voc × (1 + βVoc × (Tmin − 25 °C)) | the inverter's maximum DC voltage | IEC 62548-1:2023+AMD1:2025 |
| String voltage, the module's | the same | the module's maximum system voltage | IEC 62548-1:2023+AMD1:2025 |
| MPPT window | Ns × Vmp at the highest cell and the lowest design temperature | the MPPT range and the start voltage | the manufacturer's limit |
| Short-circuit current on an input | 1.25 × Σ (Np × Isc) | the input's maximum | IEC 62548-1:2023+AMD1:2025 |
| Operating current on an input | Σ (Np × Imp) | the input's maximum | the manufacturer's limit |
| DC/AC ratio | Σ (Ns × Np × Pmax) ÷ the rated AC power | what the manufacturer allows | the manufacturer's limit |
| String fuses | 1.25 × (Σ (Np × Isc) − Isc) | the module's maximum series fuse | IEC 62548-1:2023+AMD1:2025 |
| Voltage drop | 2 × L × I × ρ ÷ S, three-phase √3 × L × I × ρ ÷ S; ρ 0.0225 copper, 0.036 aluminium | the drawing's own limit | IEC 60364-5-52, consolidated edition 3.1 (2024), Annex G |
| Breaker | the inverter's maximum AC current | the smallest breaker on its circuit | IEC 60364-7-712:2025 |
| RCD type | the type the inverter asks for | the type drawn on its circuit | IEC 60364-7-712:2025 |
| DC SPD voltage | the highest string voltage its line reaches | the SPD's maximum continuous voltage | IEC 60364-7-712:2025 |
| Combiner box, voltage and current | the highest string voltage; 1.25 × Σ (Np × Isc) | the box's ratings | IEC 62548-1:2023+AMD1:2025 |

- **Where the formulas come from.** From published guides and manufacturers' texts that cite the standards, not from the standards' own text. Islestone's record says that its owner had them reviewed against the standards (decisions 570 and 608); nobody read them against the standards again when they came here.
- **What is not judged**: a medium-voltage circuit's voltage drop, a circuit behind an optimiser, protection settings and coordination (decision 400), the drops along a route added up.
- **The design basis** (the two temperatures and the two voltage drop limits) is typed on the drawing and has no default.

## Tables, export and print

- **The string table**: a row a string, with its input, its module, its counts, its voltages at the design temperatures, its fuses and its conductors. A figure the drawing cannot give is empty, never guessed.
- **The bill of materials**: the equipment by product, or by rating where no product is named; modules counted from the strings; conductors by type with their lengths, a margin the person sets, rounded up to whole metres. What could not be counted is named. No price and no supplier.
- **"Download CSV"** makes either table in the browser. It is recorded first (`PAGE_EXPORTED`, format `csv`). A cell that could be read as a formula is written as text.
- **The title block** holds a project, a site, a designer's name, a revision and a date. The designer's name is left out of the page's text and so out of the search.
- **The print view** (`/pm/pages/<id>/print`) shows the title block, the drawing, the string table with empty columns for what is measured on site, and the bill of materials. No check's result is printed.

## Work items

A symbol names at most one work item, by its id (decision 409), linked and unlinked in the inspector. "Create work items" makes items from unlinked symbols and from ticked strings and lines of the tables, by the canvas's own route ([canvas.md](canvas.md)). Linked symbols and work item shapes share the canvas's cap of 500. A linked item's key is drawn for a reader who may see it, and in no exported drawing.

## The array layout and the underlay

- **An array layout** (decision 414) is a grid of modules on the plan, at most 100 by 100 and 2,000 modules, upright or on its side, each module in one string or in none. The string table says how many of a string's modules are placed. The module's manufacturer, model, width and height are typed, or copied from a PV module of the equipment library (decision 579); its gaps, tilt and azimuth are the design's own.
- **The scale** belongs to the drawing: drag a line over something of known length and type the length. Without a scale, or without the module's size, a layout is drawn "Not to scale".
- **The underlay**: every image on an electrical design is a photo or a plan under the drawing, placed at the back and locked. It is an `EMBEDDED` file of the page, checked like any other ([files.md](files.md)).

## Utility scale (decision 400)

The medium-voltage symbols carry ratings and no manufacturer or model, so they have no library kind (decision 584). A relay's measuring and trip terminals must be connected (decision 585). No calculation reads a medium-voltage value. A plant that is larger than one canvas is drawn as several.

## The documentation pack and its PDF

The design documentation that IEC 62446-1 asks for, as far as the canvas holds it: the system data, the drawing, the string table, the equipment by section, the protective earth conductors, the equipment list, and the canvas's files as its datasheets. It ends with what it does not hold, says that it is **no declaration of conformity**, and holds no check's result.

- **Print**: `/pm/pages/<id>/print?view=pack`, recorded with the format `pack`.
- **PDF**: "Make PDF" (`POST /pm/pages/:pageId/electrical-pdf`, `pm_pages.edit`, a person only) queues `pm-electrical-pack-pdf`, which draws the pack as that person, in the workspace's language. The PDF is a `GENERATED` file of the page, one live at a time, checked like an upload. A new one replaces it, nobody removes it by hand (409 `ATTACHMENT_GENERATED`), and the panel says when the drawing changed since. It needs files to be open ([files.md](files.md)).
- **Who may be told of what it names.** The PDF is one file for everybody who reads the canvas, so it names the work items of the canvas's own project and of the open ones, and keeps which it named. Once one of them is closed to somebody who reads the canvas (the canvas or the item moved, or its project was made private), the PDF is given to nobody, its maker included, and the panel says so to whoever may make it again. The question is asked at every read, so none of those acts writes anything here, and a project that is opened again gives the PDF back. One from before this was kept is withheld as long as any project of the workspace is private.
- **Underlays** are drawn from their checked preview copy alone; one that cannot be drawn is named with why.

## The multi-line view

A drawing is single-line or multi-line (`meta.lineStyle`), chosen while it holds no conductor (decisions 404, 597 and 598). On a multi-line drawing each live terminal is drawn as its cores: `+` and `−`, L and N, L1 to L3 and N, or L1 to L3 for medium voltage. The names are IEC 60445's, whose text was not read. A conductor between two phases is not judged. Every calculation reads the drawing as the single-line one it stands for, so both give the same results; each drawn conductor counts as one cable.

The tests are `tests/unit/pm/electrical/`, `tests/integration/pm-electrical.test.ts`, `pm-electrical-pack.test.ts` and `pm-canvas-kind.test.ts`, and the `pm-electrical` files in `tests/rendered/`.
