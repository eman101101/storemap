/**
 * Kinds of product for the kitchen and bath department — the fixtures and the
 * cabinetry a shopper looks for there, rather than the plumber's whole range
 * (demo-catalog-kinds-hardware.mjs has that: pipes and fittings belong to the
 * Plumbing department). See demo-catalog-kit.mjs for the kind.
 */
import { kind } from "./demo-catalog-kit.mjs";

kind("bathFixture",
  "|Single-Handle|Two-Handle|Touchless|Pull-Down|Pull-Out|Widespread|Centerset|Vessel|Undermount|Drop-In|Farmhouse|One-Piece|Two-Piece|Elongated|Round|Comfort Height|Dual Flush|Tankless|WaterSense|High-Arc|Motion Sensor|Hands-Free|Magnetic Docking|Easy-Clean|Rain|Brushed Nickel|Chrome|Matte Black|Oil-Rubbed Bronze|Stainless|White|Biscuit|Bone",
  "Kitchen Faucets|Bathroom Faucets|Shower Faucets|Showerheads|Handheld Showers|Sinks|Kitchen Sinks|Bathroom Sinks|Water Filters|Garbage Disposals",
  "1.5 GPM|1.8 GPM|2.0 GPM|2.5 GPM|1.28 GPF|1.6 GPF|1.0 GPF|16 in|18 in|20 in|24 in|30 in|32 in|36 in|60 in|1/2 HP|Single|Set|1-Count|2-Pack",
  [""], [9, 1499]);

kind("cabinetry",
  "|Shaker|Slab|Flat-Panel|Raised-Panel|Beadboard|Inset|Overlay|Frameless|Framed|Soft-Close|Full-Extension|Push-to-Open|Adjustable|Stackable|Foldable|Rolling|Locking|Clear|Frosted|White|Espresso|Gray|Chrome|Matte Black|Brushed Nickel",
  "Storage Cabinets|Cabinet Organizers|Drawer Organizers|Pantry Organizers|Closet Organizers|Closet Systems|Laundry Hampers|Laundry Baskets|Trash Cans|Recycling Bins|Shelving Units|Shoe Racks|Shoe Organizers|Wall Hooks|Storage Baskets|Storage Bins|Storage Totes|Storage Drawers|Under-Bed Storage|Storage Benches|Storage Ottomans",
  "12 gal|20 gal|30 gal|32 gal|45 gal|18 qt|27 qt|18 in|24 in|30 in|36 in|42 in|48 in|60 in|72 in|1-Count|2-Count|Set|Kit|Black|White|Gray|Clear|Single",
  [""], [14.99, 599]);
