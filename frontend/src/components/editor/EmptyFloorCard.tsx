/**
 * What an empty floor, with no photo under it, says (B11): the two ways to
 * begin — a photo of the floor plan traced over, or drawing from scratch.
 *
 * It is offered here, and not in the side panel's floor section alone, because
 * someone who arrives with only a photo does not know to look for a "floor
 * plan image" setting two tabs in; and the offer is worth most before anything
 * is drawn, while the floor can still take the photo's shape.
 */
export function EmptyFloorCard({
  canMap, onTrace, onDraw,
}: {
  /** false for a role that may only look: then there is nothing here to begin */
  canMap: boolean;
  onTrace: () => void;
  /** Picks up the drawing tool; the card then stays out of the way. */
  onDraw: () => void;
}) {
  if (!canMap) return null;
  return (
    <div className="map-offer">
      <div className="map-offer-card" role="group" aria-label="Begin your map">
        <h3>Begin your map</h3>
        <p>
          Have a photo of your floor plan? Put it under the map and draw over it — or start from a blank
          floor.
        </p>
        <div className="modal-actions">
          <button type="button" className="btn" onClick={onDraw}>Start drawing</button>
          <button type="button" className="btn primary" onClick={onTrace}>Trace a photo</button>
        </div>
      </div>
    </div>
  );
}
