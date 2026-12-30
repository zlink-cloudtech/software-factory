# draw.io Style Strings

Copy into a cell's `style` attribute. Change colour values if the project overrides them. Keep the `role` markers for square entities and grid items so the checker recognises those styles.

## Nodes

```text
own component:        rounded=1;whiteSpace=wrap;html=1;fontSize=11;fillColor=#d5e8d4;strokeColor=#82b366;
adjacent system:      rounded=1;whiteSpace=wrap;html=1;fontSize=11;fillColor=#ffe6cc;strokeColor=#d79b00;
plugin / support:     rounded=1;whiteSpace=wrap;html=1;fontSize=11;fillColor=#f5f5f5;strokeColor=#999999;
caller / external:    rounded=1;whiteSpace=wrap;html=1;fontSize=11;fillColor=#ffffff;strokeColor=#000000;
risk:                 rounded=1;whiteSpace=wrap;html=1;fontSize=11;fillColor=#d5e8d4;strokeColor=#FF3333;
not implemented yet:  rounded=1;whiteSpace=wrap;html=1;fontSize=11;fillColor=#d5e8d4;strokeColor=#82b366;dashed=1;
note:                 shape=note;whiteSpace=wrap;html=1;fontSize=10;size=12;align=left;spacingLeft=4;fillColor=#f5f5f5;strokeColor=#999999;
```

## Stacked Instances

Optional notation for several instances of one service: draw two or three identical nodes (same style and size as the single node), each offset by 6 px right and 6 px up from the one in front; put the label only on the front node. Group them so they move together.

```text
back node:            <node style>   x = front.x + 12, y = front.y - 12
middle node:          <node style>   x = front.x + 6,  y = front.y - 6
front node:           <node style>   label goes here
```

## Entities (L1 Domain Architecture)

Square-cornered, coloured by kind. Show this palette in the diagram legend.

```text
configuration:        rounded=0;role=entity;whiteSpace=wrap;html=1;fontSize=11;fillColor=#d5e8d4;strokeColor=#82b366;
request state:        rounded=0;role=entity;whiteSpace=wrap;html=1;fontSize=11;fillColor=#ffffff;strokeColor=#000000;
runtime state:        rounded=0;role=entity;whiteSpace=wrap;html=1;fontSize=11;fillColor=#f5f5f5;strokeColor=#999999;
```

## Frames and Groups

```text
system boundary:      rounded=0;whiteSpace=wrap;html=1;fillColor=none;dashed=1;verticalAlign=top;align=left;spacingLeft=8;fontSize=11;strokeColor=#000000;
plugin group:         rounded=1;whiteSpace=wrap;html=1;fillColor=none;dashed=1;verticalAlign=top;fontSize=10;strokeColor=#999999;
own swimlane:         swimlane;startSize=22;whiteSpace=wrap;html=1;fontSize=11;fillColor=#d5e8d4;strokeColor=#82b366;
support swimlane:     swimlane;startSize=22;whiteSpace=wrap;html=1;fontSize=11;fillColor=#fafafa;strokeColor=#999999;
```

## Lines

```text
main flow:            edgeStyle=orthogonalEdgeStyle;rounded=0;html=1;fontSize=10;labelBackgroundColor=#ffffff;strokeColor=#82b366;endArrow=classic;endFill=1;
association:          edgeStyle=orthogonalEdgeStyle;rounded=0;html=1;fontSize=10;labelBackgroundColor=#ffffff;strokeColor=#000000;dashed=1;endArrow=open;endFill=0;
plugin / note link:   edgeStyle=orthogonalEdgeStyle;rounded=0;html=1;strokeColor=#999999;dashed=1;endArrow=none;endFill=0;fontSize=10;labelBackgroundColor=#ffffff;
with line jump:       append jumpStyle=arc;jumpSize=10;
entity operation:     edgeStyle=orthogonalEdgeStyle;rounded=0;html=1;fontSize=10;labelBackgroundColor=#ffffff;strokeColor=#666666;dashed=1;endArrow=open;endFill=0;
edge label cell:      edgeLabel;html=1;align=center;verticalAlign=middle;resizable=0;fontSize=10;labelBackgroundColor=#ffffff;
```

Stereotype label value: `&lt;&lt;watch&gt;&gt;` or `«watch»`. Second line: `«gRPC»<br><font style="font-size:9px">port 8080</font>`.

## UML Sequence

```text
lifeline (own):       shape=umlLifeline;perimeter=lifelinePerimeter;size=46;whiteSpace=wrap;html=0;fontSize=11;fillColor=#d5e8d4;strokeColor=#555555;
lifeline (adjacent):  shape=umlLifeline;perimeter=lifelinePerimeter;size=46;whiteSpace=wrap;html=0;fontSize=11;fillColor=#ffe6cc;strokeColor=#555555;
lifeline (support):   shape=umlLifeline;perimeter=lifelinePerimeter;size=46;whiteSpace=wrap;html=0;fontSize=11;fillColor=#f5f5f5;strokeColor=#555555;
lifeline (external):  shape=umlLifeline;perimeter=lifelinePerimeter;size=46;whiteSpace=wrap;html=0;fontSize=11;fillColor=#ffffff;strokeColor=#555555;
sync call:            html=0;verticalAlign=bottom;fontSize=10;strokeColor=#555555;endArrow=block;endFill=1;labelBackgroundColor=#ffffff;
async message:        html=0;verticalAlign=bottom;fontSize=10;strokeColor=#555555;endArrow=open;endFill=0;labelBackgroundColor=#ffffff;
return:               html=0;verticalAlign=bottom;fontSize=10;strokeColor=#555555;endArrow=open;endFill=0;dashed=1;labelBackgroundColor=#ffffff;
fragment (alt/opt):   shape=umlFrame;width=50;height=20;whiteSpace=wrap;html=1;fontSize=10;fillColor=none;strokeColor=#555555;
guard text:           text;html=1;align=left;verticalAlign=middle;fontSize=10;strokeColor=none;fillColor=none;
```

## UML Domain Model

```text
object:               swimlane;fontStyle=1;childLayout=stackLayout;horizontal=1;startSize=26;html=1;fontSize=11;fillColor=#d5e8d4;strokeColor=#82b366;
attribute row:        text;align=left;verticalAlign=top;spacingLeft=4;html=1;fontSize=10;
association:          endArrow=none;html=1;fontSize=10;strokeColor=#555555;labelBackgroundColor=#ffffff;
composition:          endArrow=none;startArrow=diamondThin;startFill=1;startSize=14;html=1;strokeColor=#555555;fontSize=10;labelBackgroundColor=#ffffff;
aggregation:          endArrow=none;startArrow=diamondThin;startFill=0;startSize=14;html=1;strokeColor=#555555;fontSize=10;labelBackgroundColor=#ffffff;
dependency / maps to: endArrow=open;endFill=0;dashed=1;html=1;fontSize=10;strokeColor=#555555;labelBackgroundColor=#ffffff;
```

## Business Grid

```text
header / layer label: rounded=0;role=grid-item;whiteSpace=wrap;html=1;fontStyle=1;fontSize=11;fillColor=#ffffff;strokeColor=#000000;
cell:                 rounded=0;role=grid-item;whiteSpace=wrap;html=1;fillColor=none;strokeColor=#000000;
existing:             rounded=0;role=grid-item;whiteSpace=wrap;html=1;fontSize=10;fillColor=#f5f5f5;strokeColor=#999999;
needs refactoring:    rounded=0;role=grid-item;whiteSpace=wrap;html=1;fontSize=10;fillColor=#f5f5f5;strokeColor=#FF3333;
target:               rounded=0;role=grid-item;whiteSpace=wrap;html=1;fontSize=10;fillColor=#ffffff;strokeColor=#999999;dashed=1;
```

## Export

- Desktop CLI example: `drawio -x -f png -p <page-index> -o images/NN-Diagram-name.png source.drawio`.
- Any editor or diagram tool works if it reloads the source before export; always open the resulting PNG.
