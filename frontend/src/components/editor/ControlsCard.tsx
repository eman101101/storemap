/** The "⌨ Controls" card: what the mouse and the keys do in the view that is open. */

const CONTROLS_2D: [string, string][] = [
  ['Tool + drag', 'draw shelves, walls, zones…'],
  ['Click element', 'select; drag to move; handles resize'],
  ['Round handle / R / panel', 'rotate (Shift = 15° snap)'],
  ['Click a product pin', 'select the product'],
  ['Del · arrows', 'delete · nudge (Shift = 1 m)'],
  ['Cmd/Ctrl+Z', 'undo · Shift+Z redo'],
  ['Drag empty space', 'pan · wheel zooms'],
  ['Shift-click · Shift-drag', 'take several in hand · box on open floor'],
];

const CONTROLS_3D: [string, string][] = [
  ['Click fixture', 'select it (outline + panel)'],
  ['Drag fixture', 'move on the floor (snapped)'],
  ['Drag empty space', 'orbit'],
  ['Middle mouse drag', 'pan the camera'],
  ['Wheel / pinch', 'zoom'],
  ['R · Del · arrows', 'rotate · delete · nudge'],
  ['Esc', 'deselect'],
];

export function EditorControlsCard({ view3d, onClose }: { view3d: boolean; onClose: () => void }) {
  return (
    <div className="controls-card card" role="dialog" aria-label="Editor controls">
      <div className="row-between" style={{ marginBottom: 6 }}>
        <b>{view3d ? '3D controls' : '2D controls'}</b>
        <button className="route-badge-x" onClick={onClose} aria-label="Close controls">✕</button>
      </div>
      {(view3d ? CONTROLS_3D : CONTROLS_2D).map(([k, d]) => (
        <div className="controls-row" key={k}>
          <code>{k}</code>
          <span>{d}</span>
        </div>
      ))}
    </div>
  );
}
