/**
 * The editor icon set (SVG outlines).
 */
import { type EditorTool } from '../MapCanvas';

const ICON_PATHS: Record<string, React.ReactNode> = {
  tools: <><path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18v3h3l6.3-6.3a4 4 0 0 0 5.4-5.4l-2.6 2.6-2.1-2.1 2.7-2.5Z" /></>,
  basket: <><path d="M5 9h14l-1.5 10a2 2 0 0 1-2 1.7h-7A2 2 0 0 1 6.5 19L5 9Z" /><path d="M3.5 9h17" /><path d="M8.5 9 12 3.5 15.5 9" /></>,
  groups: <><rect x="3.5" y="4.5" width="7.5" height="7.5" rx="1" /><rect x="13" y="4.5" width="7.5" height="7.5" rx="1" /><rect x="3.5" y="14" width="7.5" height="7.5" rx="1" /><rect x="13" y="14" width="7.5" height="7.5" rx="1" /></>,
  text: <><path d="M5 8V5h14v3" /><path d="M12 5v14" /><path d="M9 19h6" /></>,
  lock: <><rect x="5" y="11" width="14" height="9" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></>,
  unlock: <><rect x="5" y="11" width="14" height="9" rx="2" /><path d="M8 11V7a4 4 0 0 1 7.5-2" /></>,
  trash: <><path d="M4 7h16" /><path d="M9 7V4h6v3" /><path d="M6 7l1 13h10l1-13" /><path d="M10 11v6M14 11v6" /></>,
  cursor: <><path d="M5 3l7 17 2.5-6.5L21 11 5 3Z" /></>,
  shelf: <><rect x="4" y="5" width="16" height="4" rx="1" /><rect x="4" y="11" width="16" height="4" rx="1" /><rect x="4" y="17" width="16" height="2.5" rx="1" /></>,
  wall: <><rect x="4" y="5" width="16" height="14" rx="1" /><path d="M4 12h16M12 5v7" /></>,
  zone: <><rect x="4" y="5" width="16" height="14" rx="2" strokeDasharray="3 2.4" /></>,
  entrance: <><path d="M12 20V6" /><path d="M6.5 12.5 12 19l5.5-6.5" /><path d="M4 21h16" /></>,
  poi: <><path d="M12 21s-6.5-5.4-6.5-10a6.5 6.5 0 0 1 13 0c0 4.6-6.5 10-6.5 10Z" /><circle cx="12" cy="10.6" r="2.2" /></>,
  product: <><path d="M4 9.5 12 5l8 4.5v9L12 23l-8-4.5v-9Z" /><path d="M4 9.5 12 14l8-4.5M12 14v9" /></>,
  grad: <><path d="M2.5 9.5 12 5l9.5 4.5L12 14 2.5 9.5Z" /><path d="M6.5 11.5V16c0 1.4 2.5 2.5 5.5 2.5s5.5-1.1 5.5-2.5v-4.5" /><path d="M21.5 9.5v5" /></>,
  book: <><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v15H6.5A2.5 2.5 0 0 0 4 20.5v-15Z" /><path d="M4 18.2A2.3 2.3 0 0 1 6.3 16H20" /></>,
};

export function Icon({ name, size = 15 }: { name: string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {ICON_PATHS[name]}
    </svg>
  );
}

export function RailIcon({ id }: { id: EditorTool }) {
  const map: Partial<Record<EditorTool, string>> = {
    select: 'cursor',
    shelf: 'shelf',
    wall: 'wall',
    'aisle': 'zone',
    entrance: 'entrance',
    poi: 'poi',
    label: 'text',
    product: 'product',
  };
  return <Icon name={map[id] ?? 'cursor'} />;
}
