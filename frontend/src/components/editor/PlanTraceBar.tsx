/**
 * Over the map while a photo of the floor plan lies under the floor (B11):
 * how much of it shows, hiding it to see the map on its own, and taking it
 * away. These sit on the map and not in the side panel — on a phone the panel
 * is a drawer, and tracing means looking at the map.
 */
export function PlanTraceBar({
  opacity, onOpacity, onToggle, onRemove,
}: {
  /** How much of the photo shows, 0 to 1; 0 is hidden. */
  opacity: number;
  onOpacity: (v: number) => void;
  /** Hides the photo when it shows, and shows it again at the strength it had. */
  onToggle: () => void;
  /** Takes the photo off the floor for good. What was drawn over it stays. Left out for a role that may only look. */
  onRemove?: () => void;
}) {
  const shown = opacity > 0;
  return (
    <div className="plan-trace-bar" role="group" aria-label="Floor plan photo">
      <label>
        <span>Photo</span>
        <input
          type="range"
          min={0}
          max={1}
          step={0.05}
          value={opacity}
          onChange={(e) => onOpacity(Number(e.target.value))}
          aria-label="How much of the photo shows"
        />
      </label>
      <button type="button" className="btn sm" onClick={onToggle}>
        {shown ? 'Hide' : 'Show'}
      </button>
      {onRemove && (
        <button type="button" className="btn sm ghost" onClick={onRemove}>Remove</button>
      )}
    </div>
  );
}
