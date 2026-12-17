/** The editor tour, step by step: what each card spotlights, and the two
 *  steps that change the editor (the side panel, the 3D view) put it back
 *  afterwards. */
import type { TourStep } from '../EditorHelp';
import type { SideTab } from './shared';

/** The steps are built once per editor session: everything they close over
 *  keeps its identity, so a step's action never runs twice. */
export function buildTourSteps({ tryMode, openPanel, enter3d }: {
  tryMode: boolean;
  /** pulls the side panel out on a tab; returns the step's undo */
  openPanel: (tab: SideTab) => () => void;
  enter3d: () => void;
}): TourStep[] {
  /** how the panel step puts the drawer back — set when its action ran */
  let undoPanel: (() => void) | undefined;
  return [
    {
      title: 'Building a map, step by step',
      body: 'Draw the room in 2D, stock it with products, then walk it in 3D. Skip tour ends it anytime.',
    },
    {
      selector: '.tool-rail',
      title: 'Pick a tool — things are placed in 2D',
      body: 'Choose a tool (Shelf, Wall, Aisle / Zone, Entrance, Interest points, Add label, Add item group), then drag on the map to place it — or click once for a default-sized object.',
    },
    {
      selector: '.tool-hint',
      title: 'The hint line explains the active tool',
      body: 'Drag objects to move them, the round handles to resize or rotate. Lock items or drag empty space to pan. Delete removes whatever is selected.',
    },
    {
      // the panel button is spotlighted with the panel pulled out beside it —
      // on a phone the panel is a drawer that is shut until this runs
      selector: '.side-handle',
      title: 'Products live in the Products tab',
      body: 'This button pulls the side panel out. Its Items tab is where categories and products live: add one, pick it, then use the 📍 Add item group tool and click a spot on a shelf — the exact spot decides where the item sits in the shelf layout.',
      action: () => {
        undoPanel = openPanel('products');
      },
      undo: () => {
        undoPanel?.();
      },
      settleMs: 450,
    },
    {
      selector: '.view-toggle',
      title: '2D ⇄ 3D, same map',
      body: '2D is for drawing; 3D is the shopper’s-eye walkthrough of the very same objects. Next, the 3D controls.',
    },
    {
      selector: '.pan-pad',
      title: 'Editing in 3D',
      body: 'Drag to orbit, click a fixture to select it and drag to move it — the change applies everywhere. The camera pad pans the view.',
      action: () => enter3d(),
      settleMs: 600,
    },
    {
      selector: '.zoom-column',
      title: 'Zoom, and refit',
      body: 'Zoom in / Zoom out step the camera — the mouse wheel works too. ⤢ Re center in the top bar puts the whole floor back on screen.',
    },
    {
      title: tryMode
        ? 'The sandbox saves on this device'
        : 'Signed-in changes save automatically',
      body: tryMode
        ? 'Use ⬇ Export to download the map as a transfer bundle (.json) — import it on any device or instance to restore it.'
        : 'The badge in the top bar shows saved / saving / unsaved. ⬇ Export downloads a transfer bundle anytime.',
    },
    {
      title: 'Reopen anytime',
      body: '🎓 Tutorial restarts this walkthrough and 📖 Glossary explains every label you can see. You’re ready to build.',
    },
  ];
}
