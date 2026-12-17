/** The editor's bar: the store and its floors, the way back and on, the map
 *  tools, the help — and, for a signed-in store, how the saving stands.
 *
 *  B16: on a phone it lays out in two rows (see the stylesheet): the store and its
 *  floors with Undo, Redo and the map tools — one line at any width, the names
 *  giving way first; then the 2D / 3D switch (which over the map would take
 *  the map's own room — `view`), the help and the saving. Words give way to
 *  glyphs there; each button keeps its name. */
import { useState } from 'react';
import type { Floor, Store } from '../../types';
import { Modal } from '../ui';
import { AddFloorButton } from './FloorPanel';
import { Icon } from './icons';
import { SaveBadge, type SaveState } from './shared';

/** The 2D / 3D switch, when the bar carries it for a phone. */
export interface BarView {
  is3d: boolean;
  /** WebGL could not be had on this device: 3D is not offered */
  failed: boolean;
  onSwitch: (to3d: boolean) => void;
}

export function EditorTopBar({
  store, tryMode, floors, floorId, onSwitchFloor, onFloorCreated,
  count, undoLabel, onUndo, onRedo,
  hasSelection, onDuplicate, onRecenter, preview, onTogglePreview, onExport, onImport,
  onTour, onGlossary, saveState, onRetrySave, view, onControls,
}: {
  store: Store;
  tryMode: boolean;
  floors: Floor[];
  /** the floor open now */
  floorId: string;
  onSwitchFloor: (id: string) => void;
  onFloorCreated: (floor: Floor) => void;
  /** how many steps there are back and on */
  count: { past: number; future: number };
  /** the name of the change Undo will take back */
  undoLabel: string;
  onUndo: () => void;
  onRedo: () => void;
  /** whether an element is selected — what Duplicate needs */
  hasSelection: boolean;
  onDuplicate: () => void;
  /** fits the whole floor on screen again */
  onRecenter: () => void;
  /** true while the shopper view stands in for the editor */
  preview: boolean;
  onTogglePreview: () => void;
  /** downloads the map as a transfer bundle; failures are reported by the caller */
  onExport: () => void;
  onImport: (file: File) => void;
  onTour: () => void;
  onGlossary: () => void;
  saveState: SaveState;
  onRetrySave: () => void;
  /** given, the bar carries the 2D / 3D switch for phones */
  view?: BarView;
  /** given, the phone's map-tools menu offers the controls card (its own button over the map is a desk's) */
  onControls?: () => void;
}) {
  // mobile: the map tools (duplicate / re-center / edit) start hidden
  const [mapToolsOpen, setMapToolsOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const undoName = undoLabel && count.past > 0 ? `Undo: ${undoLabel}` : 'Undo';
  return (
    <>
      <div className="editor-top">
        {/* the bar's first line: on a phone it is one line at any width (see
            the stylesheet) — the names give way before anything moves down */}
        <div className="bar-line">
          <span className="store-name">
            {store.name}
            {tryMode && <span className="try-chip" title="No account — your map is saved on this device only">sandbox</span>}
          </span>
          <div className="floor-tabs">
            {floors.map((f) => (
              <button key={f.id} className={`floor-tab ${f.id === floorId ? 'active' : ''}`} onClick={() => onSwitchFloor(f.id)}>
                {f.name}
              </button>
            ))}
            <AddFloorButton storeId={store.id} onCreated={onFloorCreated} />
          </div>
          <div className="spacer" style={{ flex: 1 }} />
          <button className="btn sm" disabled={count.past === 0} onClick={onUndo} title={undoName} aria-label={undoName}>
            <span className="bar-glyph" aria-hidden>↩</span><span className="bar-word">Undo{undoLabel && count.past > 0 ? `: ${undoLabel}` : ''}</span>
          </button>
          <button className="btn sm" disabled={count.future === 0} onClick={onRedo} title="Redo" aria-label="Redo">
            <span className="bar-glyph" aria-hidden>↪</span><span className="bar-word">Redo</span>
          </button>
          <button
            className="btn sm map-tools-toggle"
            aria-expanded={mapToolsOpen}
            aria-label={mapToolsOpen ? 'Hide map tools' : 'Show map tools'}
            title={mapToolsOpen ? 'Hide map tools' : 'Show map tools'}
            onClick={() => setMapToolsOpen((v) => !v)}
          >
            <Icon name="tools" />
          </button>
        </div>
        <div className={`map-tools ${mapToolsOpen ? 'open' : ''}`}>
          <button
            className="btn sm"
            disabled={!hasSelection}
            title="Duplicate the selected element (offset copy)"
            onClick={onDuplicate}
          >
            ⧉ Duplicate
          </button>
          <button className="btn sm" onClick={onRecenter} title="Re-center the map on screen">⤢ Re center</button>
          <button
            className="btn sm"
            aria-pressed={preview}
            onClick={onTogglePreview}
            title="Preview — open the real shopper view on this map (search, routes, shelf planograms)"
          >
            {preview ? 'Edit' : '▶ Preview'}
          </button>
          <button className="btn sm" onClick={() => setExportOpen(true)} title="Download this map as a transfer bundle (.json)">⬇ Export</button>

          <label
            className="btn sm"
            title={tryMode ? 'Import a transfer bundle (.json) into this sandbox' : 'Restore a transfer bundle (.json) as a new store'}
          >
            ⬆ Import
            <input
              type="file"
              accept="application/json,.json"
              hidden
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = '';
                if (f) onImport(f);
              }}
            />
          </label>
          {onControls && (
            <button className="btn sm phone-only" onClick={onControls} title="What a drag, a pinch and the keys do in the view that is open">⌨ Controls</button>
          )}
        </div>
        {view && (
          <div className="bar-view" role="group" aria-label="View">
            <button className={!view.is3d ? 'active' : ''} aria-pressed={!view.is3d} onClick={() => view.onSwitch(false)} title="2D editor">
              2D
            </button>
            <button
              className={view.is3d ? 'active' : ''}
              aria-pressed={view.is3d}
              disabled={view.failed}
              onClick={() => view.onSwitch(true)}
              title={view.failed ? "3D editor — this device can't draw it" : '3D editor — tap to select, drag to move'}
            >
              3D
            </button>
          </div>
        )}
        <button className="btn sm" onClick={onTour} title="Step-by-step tour of the editor" aria-label="Tutorial"><Icon name="grad" size={13} /> <span className="bar-word">Tutorial</span></button>
        <button className="btn sm" onClick={onGlossary} title="What every label means" aria-label="Glossary"><Icon name="book" size={13} /> <span className="bar-word">Glossary</span></button>
        {tryMode ? (
          <span className="muted" style={{ fontSize: 12, alignSelf: 'center' }}>sandbox</span>
        ) : (
          <SaveBadge state={saveState} onRetry={onRetrySave} />
        )}
      </div>

      {exportOpen && (
        <Modal title="Export this map?" onClose={() => setExportOpen(false)}>
          <p className="muted" style={{ marginTop: -6 }}>
            This downloads <b>{store.name}</b> as a transfer bundle (.json). Import it on any other
            device or instance to restore or move the map.
          </p>
          <div className="modal-actions">
            <button className="btn" onClick={() => setExportOpen(false)}>Cancel</button>
            <button className="btn primary" onClick={() => { setExportOpen(false); onExport(); }}>
              ⬇ Download export
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}
