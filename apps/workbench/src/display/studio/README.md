# Display drawing

`DisplaySurface` is an SVG viewport (including inside another SVG). Pass a validated
`definition`, the instance's accepted `values` keyed by input name, and resolved
`images` keyed by resource name. `DisplayEditor` shares the same properties.
Key it by device identity. Give its parent a width and height. Return changes via
`onChange(next)`, provide `onBack()` and optionally `onUndo` and `onRedo`.
Pass `saveKey` with `onSave` to commit the active text field and save its
accepted revision. Return a promise resolving to false if the editor rejected
the change. Incomplete formulas remain in the field.
History, input sampling, wiring, and storage belong to the host. A gesture
produces at most one definition change. Moving a layer by dragging only changes
literal coordinates. The context menu's translation action offsets formulas too.
Edge handles resize one dimension. Corner handles preserve image proportions
by default. Formula-controlled dimensions stay intact. Drag the round handle
to rotate an object around its anchor. Hold Shift to snap to 15° increments.
An angle expression controls the rotation and hides the handle.

Drag text or a shape from the toolbar to place its centre at the drop point.
Open the shape picker to click or drag a specific shape. Dragging the toolbar
button again uses the last shape placed. Drop a single PNG, JPEG or WebP file
onto the drawing to add an image. Edit an object's name in the inspector heading.
Double-click a standalone shape or text object to focus its content.

The layer list stays open while inspecting objects. Select a row to edit it,
Shift-click to extend a range or Ctrl/Cmd-click to add or remove a layer.
The eye controls visibility in the editor. Picking a thumbnail previews that
picture on the layer. Use the atlas editor to change the actual mapping.

The editor starts from the receiver's inputs, including latched values.
Before the first tick, an entirely hidden drawing opens with one illustration.
Hidden objects with unknown coordinates use separate provisional positions.
Visibility and picture choices survive selection, drawing edits and undo within
the editor. They never change the definition, runtime inputs or circuit output.
Restore the circuit view to clear them. Pass `hasTicks` and `running` so the
first tick and resuming playback also return to circuit output.

`definition.ts` exports `parseDisplay(text)`, `validateDisplay(value)` and
`serializeDisplay(definition)`. They throw on invalid input. When changing
ports on an already validated drawing, `validateDisplay(next, "inputs")`
identifies affected layers by their visible names. Source editing uses IDs.
An item with `waiting` set is missing a sample. Zero is a valid reading,
and unknown bits and error signals still produce diagnostics. The headless
`displayFrame(definition, values)` in `frame.ts` resolves the same draw order,
positions, dimensions and text as the UI. A standalone example is

```json
{
  "version": 1,
  "size": [240, 120],
  "inputs": [{ "name": "Count", "width": 8 }],
  "update": "live",
  "layers": [
    {
      "id": "label",
      "kind": "text",
      "x": 120,
      "y": 40,
      "size": 28,
      "content": "Total {Count}",
      "color": "#18334d"
    },
    {
      "id": "track",
      "kind": "rect",
      "x": 24,
      "y": 84,
      "anchor": "left",
      "width": "Count[3:0] * 12",
      "height": 8,
      "fill": "#078265"
    }
  ]
}
```

`values` contains high-bit-first strings such as `{Count:"00110010"}`. Missing
values, null, unknown bits (x) and error bits (E) do not stand for zero.
Only selected bits are read. Numeric properties accept literals or expressions
with named unsigned inputs, bit selection, parentheses, `+ - * / %`, comparisons,
`! && ||` and `?:`. Division may yield a fraction. Unsafe magnitudes and division
by zero are errors. Formula length is limited to 4096 code units and 256 tokens.
Inputs have 1–32 bits. An update rule of `{"onChange":"Frame"}` requests a new
batch on changes to that input. Both components always use the batch passed in.

## Objects and resources

The first layer is at the back. Each layer has a unique string `id`, optional
`name`, `x`, `y` and optional `visible` expression (zero hides the layer).
A `group` contains a nonempty `children` array of objects using local coordinates.
The other kinds use `anchor` (center, left, right, top, bottom), `angle` in
degrees and `opacity` in the range 0–1. Anchors default to center.

- `text` uses `size`, `color`, optional `bold` and one `content` string.
  Plain text can contain any number of expressions, e.g.
  `Total {Count} / {Limit}` or `HP {D[7:0]-100}`. Write `{{` and `}}` for
  literal braces. A missing or invalid sample replaces only its expression
  with a dash. To select literal strings use `{Count > 8 ? "high" : "low"}`.
  Append a format such as `{Count:02X}` to display a number with zero padding.
  The format accepts an optional `s` for a signed input or bit range,
  an optional minimum digit count from 1 to 64 and a final base letter
  (`b`, `o`, `d`, `X`). For example, `{D[3:0]:s02d}` displays 1111 as −01.
- `rect`, `ellipse` and `line` use `width`, `height`, `fill`, optional `stroke`,
  `thickness` and rectangle `radius`. A line uses signed width and height
  as its displacement and defaults to the fill colour for its stroke.
  Colours are six-digit hex strings or `none`. Fill and text colour
  can also be choices with two colour strings. A shape can carry its own
  optional centred `content` string using the same expressions as text. The
  caption moves and rotates with the shape. Omit `size` and `color` to let the
  renderer estimate a fitting size and contrasting colour. Set them or `bold`
  to style the caption explicitly. For example, a counter badge can be written
  as `{"id":"badge","kind":"ellipse","x":80,"y":40,"width":120,"height":48,"fill":"#078265","content":"Count {Count}"}`.
- `image` uses `width`, `height` and `source`. One key selects a static image.
  A mapping such as `{"index":"Count[1:0]","frames":{"0":null,"1":"lamp"}}`
  selects a key by number. Null means intentional absence. Unmapped numbers
  and unresolved files produce diagnostics. The editor marks the active number
  and shows missing files even for inactive numbers. Open the image grid and
  pick a number to preview it or replace its image. Optional properties are `fit`
  (contain, cover, stretch), `flipX`, `flipY` and `pixelated`.

Use `assets` on the definition for the key-to-relative-path map, e.g.
`{"lamp":"images/light.png"}`. The host resolves paths within the project,
validates files and supplies their URLs in `images`. Provide
`importImage(file)` returning a promise of `{key,path,url}` or null on cancellation.
Keep each key stable and supply the new URL in `images`. Only resource keys
and relative paths are persisted. `referencedAssets(definition)` collects
used keys across groups, hidden objects and all possible image numbers.

Shift-click or check rows in the layer list to select several objects.
Group contiguous layers, then double-click to edit a member. Grouping keeps
each movement. Choose a member in the group's position controls to adopt both
coordinates of its anchor in one edit. Inside the member, either axis can also
be transferred separately. When this would replace independent expressions,
review their offsets together. The offsets use the batch at the time of
selection, even if simulation continues. Ungrouping expands shared position
and visibility into independent formulas in a single undoable edit.
Source changes can be limited to one property. Copying with a new source
changes only input references and keeps text and resource keys intact.

Run the standalone tests from this directory with `node --test *.test.ts`.

Type a new input name in a formula to declare its width inline. Enter or blur
the formula to apply it. The input declaration and the formula are independent
edits. The editor only appends new ports. Editing an existing connection
belongs to the device. Dragging holds the current input batch for the drawing
until pointer release. Escape cancels the gesture.
