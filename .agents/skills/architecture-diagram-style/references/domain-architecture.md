# Domain Architecture Diagram (L1)

This covers drawing only. Content rules belong to the L1 method (the architecture-l1 skill, when available).

- Value streams horizontally (L0 names and order), subdomains vertically.
- Stages this layer does not own keep their column; the owning layer is noted under the header and the cells stay empty.
- Activities: rounded rectangles with verb-object text. Solid arrows link activities in request order; branch conditions beside the line.
- Termination paths (rejection, timeout, cancellation) connect to terminal activities. From the entry, solid lines reach every terminal state.
- Entities: square-cornered rectangles grouped at the bottom. Dashed arrows from activity to entity labelled create, read, update.
- Line colours: activity-flow solid lines use one colour (default `#000000`, or the main-flow colour); create/read/update dashed arrows are grey `#666666` by default. Record both in the legend.
- A non-persisted runtime view drawn as an input source uses the runtime-state colour and the label "not persisted, rebuilt from <source-system>". Data only read from another system is drawn as an external source in the external colour.
- Colour entities by kind (default: configuration `#d5e8d4`/`#82b366`, request state `#ffffff`/`#000000`, runtime state `#f5f5f5`/`#999999`); show the palette in the legend.
- Shapes by kind: activities rounded, entities square-cornered, components by ownership colour.
- Spacing between activities, and between activities and entities, at least 30 px horizontally and vertically; lines never cross unrelated nodes; use jumps where crossing is unavoidable.
