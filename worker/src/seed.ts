/**
 * Demo map generator — pure row arrays inserted via D1 batches. Seeds the
 * three homepage examples (Walmart, Home Depot and the Convenience Store: every
 * department area carries shelf groups — ONE titled pin per group sized to
 * the group's plan length, items stocked as planogram-only `groupOnly`
 * facings) under built-in demo owner accounts (`*@storemap.demo`). No login
 * exists for those accounts — a demo store is edited through its spec, or
 * after its owner_id is pointed at a real user.
 * Former examples (Freshmart Downtown, Annex Market, Harbor Warehouse,
 * Megamart Central, Maple Corner Store, Grand Mart) are retired on boot.
 *
 * Parity with backend/scripts/seed-demo.mjs + demo-specs.mjs — the same
 * floor plans, catalogue, stocking and photo urls; keep the two in step.
 *
 * Every catalogue item faces on a shelf: a shopper's search lists an item
 * with no facing as "out of stock". And the demo photos are stored IN the
 * database (the `media` table, see media.ts) — a present store is never
 * rebuilt because a photo changed; its product urls are updated in place.
 */
import type { Env } from './config';
import { all, first, run } from './db';
import { newId } from './util';
import { demoPhotoUrl } from './media';

/** id, floor_id, type, shape, geometry, label, color, z_index — meta is inlined as '{}' in the SQL. */
type ElemRow = [string, string, string, string, string, string, string, string, number];
type ProdRow = [string, string, string | null, string, string, string, string, string, number, string];
type LocRow = [string, string, string, number, number, string];

const ELEMENT_SQL = `INSERT INTO map_elements (id, floor_id, type, shape, geometry, label, color, meta, z_index)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`;
const PRODUCT_SQL = `INSERT INTO products (id, store_id, category_id, name, brand, sku, barcode, description, price, image_url)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;
const LOCATION_SQL = `INSERT INTO product_locations (id, product_id, floor_id, x, y, rot, meta) VALUES (?, ?, ?, ?, ?, 0, ?)`;

/** Chunk statements — D1 batches stay comfortably within limits. */
function chunks<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

async function insertAll(env: Env, sql: string, rows: unknown[][]): Promise<void> {
  for (const chunk of chunks(rows, 40)) {
    await env.DB.batch(chunk.map((r) => env.DB.prepare(sql).bind(...r)));
  }
}

/** Create (or reuse) a demo owner account; returns its id. */
async function ensureDemoOwner(
  env: Env,
  email = 'annex@storemap.demo',
  name = 'Annex Demo',
  providerSub = 'annex-demo'
): Promise<string> {
  const owner = await first(env, 'SELECT id FROM users WHERE email = ?', email);
  if (owner) return owner.id as string;
  const uid = newId();
  await env.DB
    .prepare("INSERT INTO users (id, email, name, provider, provider_sub) VALUES (?, ?, ?, 'dev', ?)")
    .bind(uid, email, name, providerSub)
    .run();
  return uid;
}

/**
 * Brings a demo store's listing — its name, address, description and hours —
 * to its spec's. An example that was renamed or described afresh has to reach
 * the databases that seeded it under the old name; nothing is written while
 * they agree.
 */
async function syncStoreListing(env: Env, storeId: string, spec: Spec): Promise<void> {
  const row = await first(env, 'SELECT name, address, description, hours FROM stores WHERE id = ?', storeId);
  if (!row) return;
  if (row.name === spec.name && row.address === spec.address && row.description === spec.description && row.hours === spec.hours) return;
  await env.DB
    .prepare('UPDATE stores SET name = ?, address = ?, description = ?, hours = ? WHERE id = ?')
    .bind(spec.name, spec.address, spec.description, spec.hours, storeId)
    .run();
}

async function ensureStore(
  env: Env,
  ownerId: string,
  opts: { slug: string; name: string; address: string; description: string; hours: string; floorName: string; w: number; h: number }
): Promise<{ id: string; floorId: string }> {
  let store = await first(env, 'SELECT id FROM stores WHERE slug = ?', opts.slug);
  if (!store) {
    const sid = newId();
    await env.DB
      .prepare(
        `INSERT INTO stores (id, owner_id, name, slug, address, description, hours, is_public)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1)`
      )
      .bind(sid, ownerId, opts.name, opts.slug, opts.address, opts.description, opts.hours)
      .run();
    store = { id: sid };
  }
  let floor = await first(env, 'SELECT id FROM floors WHERE store_id = ? ORDER BY level LIMIT 1', store.id);
  if (!floor) {
    const fid = newId();
    await env.DB
      .prepare('INSERT INTO floors (id, store_id, name, level, width_m, height_m) VALUES (?, ?, ?, 1, ?, ?)')
      .bind(fid, store.id, opts.floorName, opts.w, opts.h)
      .run();
    floor = { id: fid };
  } else {
    // Keep the floor's size in sync with the spec on re-seed (backend parity).
    await env.DB
      .prepare('UPDATE floors SET width_m = ?, height_m = ? WHERE id = ?')
      .bind(opts.w, opts.h, floor.id)
      .run();
  }
  return { id: store.id as string, floorId: floor.id as string };
}

/* ════════════════ Walmart Example ════════════════ */

const WW = 96;
const WH = 62;

/** The areas that hold no products — the plan's own colours for them. */
const WM_CHECKOUT = '#8b84b8'; // lavender checkout lanes
const WM_RESTROOM = '#2d809d'; // teal
const WM_SERVICE = '#9aa0a6'; // customer service grey
const WM_BANK = '#b23a5b'; // crimson
const WM_OFFICE = '#c3c7cc';

/** Pack variants per food base — trimmed from the old demo's ten so the
 *  catalog stays a sane size (~900 SKUs). */
const WM_VARIANTS = ['', ' Family Pack', ' Value Pack', ' 2-pack'];

const BRANDS = ['Fresh Farm', 'GreenVale', 'Sun Grove', 'Meadow', 'Olympus', 'Stone Oven', 'Napoli', 'Glacier', 'Nord Haus', 'Terra'];

const FM_VARIANTS = ['', ' Family Pack', ' Value Pack', ' Twin Pack', ' Jumbo', ' Party Size', ' Mini Pack', ' 2-pack', ' 3-pack', ' Multipack'];

const FM_DEPTS = [
  { name: 'Dairy', color: '#efc24a', icon: '🥛', items: ['Organic Whole Milk 1L', 'Semi-Skimmed Milk 2L', 'Oat Drink Barista 1L', 'Greek Yogurt 500g', 'Natural Yogurt 4-pack', 'Strawberry Yogurt 6-pack', 'Kefir 1L', 'Salted Butter 250g', 'Unsalted Butter 250g', 'Mild Cheddar Block 350g', 'Mature Cheddar Block 350g', 'Mozzarella Ball 125g', 'Feta Cheese 200g', 'Cream Cheese Tub 300g', 'Cottage Cheese 250g', 'Double Cream 500ml', 'Crème Fraîche 250ml', 'Brie Wheel 200g', 'Gouda Slices 200g', 'Lactose-Free Milk 1L'] },
  { name: 'Produce', color: '#55a64f', icon: '🥬', items: ['Bananas (bunch)', 'Fuji Apples 4-pack', 'Granny Smith Apples 6-pack', 'Navel Oranges 2kg Bag', 'Clementines 1kg', 'Lemons 4-pack', 'Strawberries 400g', 'Blueberries 150g', 'Raspberries 150g', 'Seedless Grapes 500g', 'Avocados (2-pack)', 'Baby Spinach 120g', 'Rocket Salad 100g', 'Roma Tomatoes 500g', 'Cherry Tomatoes 250g', 'Cucumbers (3-pack)', 'Red Bell Peppers (3-pack)', 'Broccoli Head', 'Carrots 1kg Bag', 'Russet Potatoes 2kg Bag'] },
  { name: 'Beverages', color: '#3d7fc2', icon: '🧃', items: ['Orange Juice 1L', 'Apple Juice 1L', 'Sparkling Water 6×500ml', 'Still Water 6×1.5L', 'Cola 2L', 'Lemon-Lime Soda 2L', 'Ginger Beer 4-pack', 'Iced Tea Lemon 1.5L', 'Cold Brew Coffee 1L', 'Ground Coffee 500g', 'Espresso Beans 1kg', 'Green Tea 40 Bags', 'English Breakfast Tea 80 Bags', 'Hot Chocolate Mix 400g', 'Energy Drink 4-pack', 'Tonic Water 6-pack', 'Almond Milk 1L', 'Coconut Water 1L', 'Sparkling Lemonade 750ml', 'Green Smoothie 400ml'] },
  { name: 'Snacks', color: '#e2663a', icon: '🍿', items: ['Sea Salt Crisps 150g', 'Salt & Vinegar Crisps 150g', 'Tortilla Chips 300g', 'Salsa Dip 300g', 'Salted Peanuts 200g', 'Roasted Cashews 200g', 'Mixed Nuts 300g', 'Sweet Popcorn 100g', 'Milk Chocolate Bar 100g', 'Dark Chocolate 70% 100g', 'Choc Chip Cookies 300g', 'Oat Raisin Cookies 250g', 'Digestive Biscuits 400g', 'Jaffa Cakes 12-pack', 'Cereal Bar 6-pack', 'Salted Pretzels 250g', 'Rice Cakes 150g', 'Gummy Bears 200g', 'Pretzel Sticks 100g', 'Trail Mix 150g'] },
  { name: 'Bakery', color: '#c9883b', icon: '🥖', items: ['Sourdough Loaf', 'Wholemeal Loaf 800g', 'Multiseed Bloomer', 'Baguettes (2-pack)', 'Croissants 4-pack', 'Pain au Chocolat 4-pack', 'Blueberry Muffins 4-pack', 'Cinnamon Rolls 4-pack', 'Bagels 6-pack', 'Tortilla Wraps 8-pack', 'Pita Breads 6-pack', 'Garlic Ciabatta', 'Brioche Buns 6-pack', 'Chelsea Buns 6-pack', 'Doughnuts 5-pack', 'Baguette', 'Multiseed Rolls 6-pack', 'Cinnamon Rolls 2-pack', 'Madeleines 6-pack', 'Apple Turnovers 4-pack'] },
  { name: 'Frozen', color: '#5db1ec', icon: '🧊', items: ['Frozen Pepperoni Pizza', 'Frozen Margherita Pizza', 'Frozen Berry Mix 500g', 'Garden Peas 1kg', 'Sweetcorn 1kg', 'French Fries 1.5kg', 'Vanilla Ice Cream 1L', 'Chocolate Ice Cream 1L', 'Salted Caramel Ice Cream 500ml', 'Fish Fingers 20-pack', 'King Prawns 400g', 'Frozen Salmon Fillets 2-pack', 'Chicken Nuggets 750g', 'Veg Spring Rolls 8-pack', 'Frozen Waffles 10-pack', 'Ice Lollies 8-pack', 'Frozen Berries 300g', 'Garlic Bread 400g', 'Hash Browns 1kg', 'Onion Rings 750g'] },
  { name: 'Household', color: '#9dc3de', icon: '🧻', items: ['Kitchen Roll 4 Rolls', 'Bath Tissue 9 Rolls', 'Bin Bags 30L 20-pack', 'Washing Up Liquid 500ml', 'Laundry Pods 30-pack', 'Fabric Softener 1.5L', 'Antibacterial Spray 750ml', 'Glass Cleaner 500ml', 'Bleach 750ml', 'Sponges 6-pack', 'Scourer Pads 4-pack', 'Dishwasher Tablets 40-pack', 'Trash Bags 60L 15-pack', 'Aluminum Foil 30m', 'Cling Film 30m', 'Baking Paper 25m', 'Air Freshener 300ml', 'Hand Soap 500ml', 'Shower Cleaner 750ml', 'Furniture Polish 300ml'] },
  { name: 'Meat & Seafood', color: '#d93a42', icon: '🥩', items: ['Chicken Breast Fillets 1kg', 'Chicken Thighs 750g', 'Whole Chicken 1.6kg', 'Beef Mince 500g', 'Pork Mince 500g', 'Ribeye Steak 300g', 'Sirloin Steak 300g', 'Lamb Chops 400g', 'Pork Loin Chops 6-pack', 'Bacon Rashers 300g', 'Streaky Bacon 200g', 'Pork Sausages 8-pack', 'Chorizo Ring 250g', 'Honey-Roast Ham 200g', 'Turkey Slices 150g', 'Salmon Fillets 2-pack', 'Cod Fillets 2-pack', 'Tuna Steaks 2-pack', 'Peeled Prawns 200g', 'Smoked Salmon 180g'] },
  { name: 'Home & DIY', color: '#8a5fd4', icon: '🔧', items: ['Light Bulbs 4-pack', 'Batteries AA 8-pack', 'Picture Hooks 50-pack', 'Duct Tape 50m', 'Super Glue 3-pack', 'Screwdriver Set 6pc', 'Felt Pads 40-pack', 'Door Stop 2-pack', 'Laundry Rack Foldable', 'Storage Boxes 3-pack', 'Door Mat 60×40', 'Extension Lead 4-way', 'Smoke Alarm', 'Indoor Thermometer', 'Cup Hooks 20-pack', 'Furniture Sliders 8-pack', 'Wall Anchors 100-pack', 'Utility Knife', 'Measuring Tape 5m', 'Spirit Level 60cm'] },
  { name: 'Health & Beauty', color: '#f0824c', icon: '🧼', items: ['Toothpaste 100ml', 'Shampoo 400ml', 'Conditioner 400ml', 'Shower Gel 500ml', 'Soap Bar 4-pack', 'Hand Cream 75ml', 'Roll-on Deodorant', 'Razor Blades 4pc', 'Cotton Pads 60pc', 'Lip Balm 4-pack', 'Mouthwash 500ml', 'Dental Floss 50m', 'Sun Cream SPF30 200ml', 'Hand Sanitiser 250ml', 'Face Wipes 25pc', 'Bath Salts 900g', 'Body Lotion 400ml', 'Hair Gel 250ml', 'Cotton Buds 200pc', 'Plasters 60-pack'] },
];

/** Food departments reuse the Freshmart item pools — demo-photos.json covers
 *  them, so their planograms carry real photos. */
const wmFood = (deptName: string, name?: string): SpecCat => {
  const src = FM_DEPTS.find((d) => d.name === deptName)!;
  return { name: name ?? src.name, color: src.color, icon: src.icon, items: src.items };
};

const WM_FOOD_CATS: SpecCat[] = [
  wmFood('Dairy', 'Dairy & Cheese'),
  { name: 'Deli & Cheese', color: '#f2a93b', icon: '🧀', items: ['Honey-Roast Ham 200g', 'Pork Sausages 8-pack', 'Chorizo Ring 250g', 'Bacon Rashers 300g', 'Smoked Salmon 180g', 'Mild Cheddar Block 350g', 'Mature Cheddar Block 350g', 'Gouda Slices 200g', 'Brie Wheel 200g', 'Feta Cheese 200g', 'Cream Cheese Tub 300g', 'Mozzarella Ball 125g'] },
  { name: 'Adult Beverages', color: '#7b5aa6', icon: '🍷', items: ['Cabernet Sauvignon 750ml', 'Chardonnay 750ml', 'Prosecco 750ml', 'Lager 12-pack', 'IPA 6-pack', 'Stout 4-pack', 'Whisky 700ml', 'Vodka 700ml', 'Gin 700ml', 'Spiced Rum 700ml', 'Aperitivo 700ml', 'Alcohol-Free Beer 6-pack'] },
  wmFood('Snacks', 'Snacks & Candy'),
  { name: 'Breakfast & Coffee', color: '#9a6b45', icon: '☕', items: ['Ground Coffee 500g', 'Espresso Beans 1kg', 'Cold Brew Coffee 1L', 'Green Tea 40 Bags', 'English Breakfast Tea 80 Bags', 'Hot Chocolate Mix 400g', 'Corn Flakes 500g', 'Granola 500g', 'Porridge Oats 1kg', 'Pancake Mix 500g', 'Cereal Bar 6-pack', 'Protein Bars 6-pack'] },
  { name: 'Pantry', color: '#9e9b33', icon: '🥫', items: ['Spaghetti 500g', 'Penne Rigate 500g', 'Basmati Rice 1kg', 'Long Grain Rice 1kg', 'Tomato Passata 700ml', 'Chopped Tomatoes 400g', 'Baked Beans 400g', 'Chickpeas 400g', 'Olive Oil 500ml', 'Sunflower Oil 1L', 'Tomato Ketchup 550g', 'Mayonnaise 400ml', 'Peanut Butter Smooth 350g', 'Honey Squeeze Bottle 350g', 'Instant Coffee 100g', 'Granulated Sugar 1kg', 'Plain Flour 1.5kg', 'Egg Noodles 250g'] },
  wmFood('Beverages', 'Drinks'),
  wmFood('Meat & Seafood'),
  wmFood('Frozen'),
  wmFood('Bakery'),
  wmFood('Produce', 'Fresh Produce'),
  wmFood('Household', 'Paper & Cleaning'),
  wmFood('Health & Beauty', 'Personal Care'),
];

/** General-merchandise departments — photo-less items that planogram as
 *  colored diagram tiles (the plan's blue areas). */
const WM_GM_CATS: SpecCat[] = [
  { name: 'Auto Care', color: '#3e4a52', icon: '🚗', items: ['Motor Oil 5W-30 5L', 'Car Wash Shampoo 2L', 'Wiper Blades Pair', 'Car Air Freshener', 'Jump Starter 600A', 'Tire Inflator 12V', 'Coolant 50/50 4L', 'Car Wax 500ml'] },
  { name: 'Sports & Outdoors', color: '#2e9e6b', icon: '🏕️', items: ['Camping Chair', 'Yoga Mat 6mm', 'Basketball Size 7', 'Bike Helmet Adult', 'Tent 4-Person', 'Dumbbell Set 20kg', 'Resistance Bands 5-pack', 'Sleeping Bag'] },
  { name: 'Toys & Games', color: '#b876c8', icon: '🧸', items: ['Building Bricks 500pc', 'Board Game Classic', 'Action Figure 30cm', 'Puzzle 1000pc', 'RC Car 1:16', 'Plush Bear 40cm', 'Race Track Set', 'Card Game Deck'] },
  { name: 'Electronics', color: '#3f5ba8', icon: '📺', items: ['Smart TV 50"', 'Wireless Earbuds', 'Laptop 15"', 'Tablet 10"', 'Bluetooth Speaker', 'Power Bank 20000mAh', 'Smart Watch', 'HDMI Cable 2m'] },
  { name: 'Home Office', color: '#c9a227', icon: '🖱️', items: ['Desk Lamp LED', 'Office Chair Mesh', 'Notebook 3-pack', 'Gel Pens 12-pack', 'Stapler Heavy Duty', 'Sticky Notes 12-pack', 'Desk Organizer', 'Paper Ream 500 Sheets'] },
  { name: 'Pet Care', color: '#5f8a8b', icon: '🐾', items: ['Dog Dry Food 12kg', 'Cat Litter 10L', 'Pet Shampoo 250ml', 'Dog Chew Toy', 'Cat Tree Tower', 'Aquarium Filter', 'Bird Seed 3kg', 'Pet Bowl Set'] },
  { name: 'Auto Accessories', color: '#7a8a99', icon: '🛞', items: ['Phone Car Mount', 'Seat Covers 2pc', 'Floor Mats 4pc', 'Trunk Organizer', 'Car Charger 2-port', 'Roof Cargo Box', 'Tow Rope 4t', 'Ice Scraper'] },
  { name: 'Outdoor & Garden', color: '#86b83e', icon: '🪴', items: ['Garden Hose 20m', 'Patio Chair Foldable', 'Charcoal 5kg', 'Planter Pot 30cm', 'Watering Can 10L', 'Lawn Seed 2kg', 'Garden Trowel', 'String Lights 10m'] },
  { name: 'Tools & Hardware', color: '#b5723a', icon: '🔧', items: ['Cordless Drill 18V', 'Claw Hammer 16oz', 'Screwdriver Set 12pc', 'Tape Measure 8m', 'Utility Knife', 'Duct Tape 50m', 'Picture Hooks 50-pack', 'Wall Anchors 100-pack'] },
  { name: 'Books & Media', color: '#4f7fb0', icon: '📚', items: ['Bestseller Novel', 'Cookbook Hardcover', 'Kids Storybook', 'Travel Guide', 'Journal Notebook', 'Magazine Special', 'Calendar 2027', 'Poster Print 60×90'] },
  { name: 'Arts & Crafts', color: '#d9924a', icon: '🎨', items: ['Acrylic Paint Set', 'Canvas 40×50 2-pack', 'Yarn 4-pack', 'Scrapbook Kit', 'Glue Gun + Sticks', 'Beads Assortment 2000pc', 'Brush Set 10pc', 'Origami Paper 200pc'] },
  { name: 'Celebrate', color: '#ee8fb0', icon: '🎉', items: ['Birthday Balloons 20pc', 'Party Banner', 'Gift Wrap Roll 30m', 'Greeting Cards 8pc', 'Birthday Candles 24pc', 'Confetti 3-pack', 'Party Bags 10pc', 'Number Balloon 90cm'] },
  { name: 'Seasonal', color: '#2e6b5e', icon: '🎄', items: ['Christmas Wreath 40cm', 'Fairy Lights 20m', 'Easter Basket', 'Halloween Pumpkin Decor', 'Beach Towel 2-pack', 'Sunshade UV 50', 'Advent Calendar', 'Door Wreath Hanger'] },
  { name: 'Home & Bedding', color: '#7c8fcb', icon: '🛏️', items: ['Duvet Cover Queen', 'Pillows 2-pack', 'Bed Sheet Set Queen', 'Throw Blanket Soft', 'Blackout Curtains 2pc', 'Storage Bins 6-pack', 'Laundry Basket Foldable', 'Mattress Topper Queen'] },
  { name: 'Kitchen & Dining', color: '#c0626e', icon: '🍽️', items: ['Frying Pan 28cm', 'Dinner Set 16pc', 'Cutlery Set 24pc', 'Mixing Bowls 5pc', 'Coffee Maker 12-cup', 'Cutting Board Bamboo', 'Food Containers 10pc', 'Kettle 1.7L'] },
  { name: 'Boys', color: '#4e9bd6', icon: '👕', items: ['Boys Tee 3-pack', 'Boys Jeans', 'Boys Hoodie', 'Boys Shorts 2-pack', 'Boys Pajama Set', 'Boys Sneakers'] },
  { name: 'Girls', color: '#d98bb8', icon: '👗', items: ['Girls Tee 3-pack', 'Girls Leggings 2-pack', 'Girls Dress', 'Girls Hoodie', 'Girls Pajama Set', 'Girls Sneakers'] },
  { name: 'Baby', color: '#f4a98a', icon: '🍼', items: ['Baby Onesies 5-pack', 'Diapers Size 4 44pc', 'Baby Wipes 12-pack', 'Baby Lotion 500ml', 'Baby Bottle 2-pack', 'Baby Sleep Sack'] },
  { name: 'Shoes', color: '#a5896b', icon: '👟', items: ['Sneakers Unisex 42', 'Running Shoes', 'Sandals Pair', 'Slippers Fleece', 'Hiking Boots', 'Kids Light-up Sneakers'] },
  { name: 'Mens', color: '#5a6b8c', icon: '👔', items: ["Men's Tee 3-pack", "Men's Jeans", "Men's Polo", "Men's Hoodie", "Men's Chinos", "Men's Belt Leather"] },
  { name: 'Ladies', color: '#d4788f', icon: '👚', items: ["Ladies' Tee 3-pack", "Ladies' Jeans", "Ladies' Blouse", "Ladies' Cardigan", "Ladies' Leggings", "Ladies' Scarf"] },
  { name: 'Pharmacy', color: '#2f9c8f', icon: '💊', items: ['Pain Reliever 500mg 24pc', 'Vitamin C 1000mg 60pc', 'First Aid Kit 60pc', 'Allergy Tablets 30pc', 'Cough Syrup 100ml', 'Bandages 100pc', 'Antacid Chewables 96pc', 'Electrolyte Powder 10-pack'] },
];

/** One colour per department: it fills the department's shelves, tints its
 *  area and colours its category chip — the categories are the source. */
const WM_COLORS: Record<string, string> = Object.fromEntries([...WM_FOOD_CATS, ...WM_GM_CATS].map((c) => [c.name, c.color]));

export function walmartSpec(): Spec {
  const elements: SpecEl[] = [];

  /* ---------- walls: the plan's outline, then its interior partitions ------- */
  const wall = (pts: [number, number][], height?: number) =>
    elements.push({
      type: 'wall', shape: 'polyline', label: '', geometry: pts,
      ...(height ? { meta: JSON.stringify({ height }) } : {}),
    });
  // The Dairy corner rises above the main back wall, the wine & beer wing runs
  // deeper than the rest of the front, and both entrances are OPEN GAPS in the
  // south edge (never walled over).
  wall([[0.4, 0.4], [21.4, 0.4], [21.4, 3.1], [95.6, 3.1], [95.6, 57.6], [87, 57.6]]);
  wall([[84, 57.6], [70.3, 57.6], [70.3, 61.4], [62.6, 61.4]]);
  wall([[57.4, 61.4], [50, 61.4], [50, 57.6], [46.4, 57.6], [46.4, 61.6], [0.4, 61.6], [0.4, 0.4]]);
  wall([[21.4, 3.1], [21.4, 6.4]]);
  // Interior partitions are low: they read as counters and rooms without
  // walling the 3D view off.
  wall([[72.4, 13.1], [81.3, 13.1], [81.3, 29.5], [72.4, 29.5], [72.4, 13.1]], 2.6);
  wall([[89.6, 3.1], [89.6, 25.6]], 2.6);
  wall([[0.4, 43.4], [7.3, 43.4], [7.3, 47.2], [0.4, 47.2]], 2.6);
  wall([[7.3, 47.2], [7.3, 45.6], [11.6, 45.6], [15.4, 48.6], [15.4, 57.4], [13.6, 57.4]], 1.1);
  wall([[17, 57.6], [17, 52.7], [33.6, 52.7], [33.6, 57.6]], 2.6);
  wall([[36.5, 57.6], [36.5, 53.3]], 1.2);
  wall([[50.2, 57.6], [50.2, 53.3]], 1.2);

  /* ---------- department areas: each the colour of the department it holds -- */
  // A rect's name draws at its centre, so an area whose centre a fixture
  // covers is two rects: the tint, and a named piece on open floor. An area
  // records the department it holds (meta.department): where that differs from
  // its name — "Produce" holding Fresh Produce — the shelves inside it are not
  // badged with it again.
  const zone = (x: number, y: number, w: number, h: number, label: string, color: string, department: string = label) =>
    elements.push({ type: 'zone', shape: 'rect', geometry: { x, y, w, h, rot: 0 }, label, color, meta: JSON.stringify({ department }) });
  const zonePoly = (pts: [number, number][], label: string, color: string, department: string = label) =>
    elements.push({ type: 'zone', shape: 'polygon', geometry: pts, label, color, meta: JSON.stringify({ department }) });
  zone(0.4, 0.4, 21, 9.2, 'Dairy', WM_COLORS['Dairy & Cheese'], 'Dairy & Cheese');

  zone(26.4, 3.3, 32.6, 10.3, 'Meat', WM_COLORS['Meat & Seafood'], 'Meat & Seafood');

  zone(59, 3.3, 15, 10.3, 'Service Meat & Seafood', WM_COLORS['Meat & Seafood'], 'Meat & Seafood');

  zone(76.6, 4.5, 13, 8.4, 'Deli', WM_COLORS['Deli & Cheese'], 'Deli & Cheese');

  zone(81.4, 12.9, 8.2, 15, 'Bakery', WM_COLORS['Bakery']);

  zone(72.4, 13.1, 8.9, 16.4, 'Bakery Kitchen', WM_COLORS['Bakery'], 'Bakery');

  zone(89.6, 3.3, 6, 22.3, 'Offices', WM_OFFICE);
  zone(0.4, 10, 9.5, 23, '', WM_COLORS['Personal Care'], 'Personal Care');

  zone(0.4, 33, 9.5, 4.4, 'Health & Beauty', WM_COLORS['Personal Care'], 'Personal Care');

  zone(19.4, 9.4, 9, 32.4, 'Frozen', WM_COLORS['Frozen']);
  zone(0.4, 37.6, 1, 3.4, '', WM_COLORS['Pharmacy'], 'Pharmacy');

  zone(1.4, 37.6, 8.4, 3.4, 'Pharmacy', WM_COLORS['Pharmacy']);
  zone(0.4, 41, 9.4, 6.2, '', WM_COLORS['Pharmacy'], 'Pharmacy');
  zone(6.5, 45.8, 9.1, 15.8, '', WM_COLORS['Adult Beverages'], 'Adult Beverages');

  zone(0.4, 47.4, 6.1, 3, 'Wine & Spirits', WM_COLORS['Adult Beverages'], 'Adult Beverages');
  zone(0.4, 50.4, 6.1, 11.2, '', WM_COLORS['Adult Beverages'], 'Adult Beverages');

  zone(17, 44.7, 35.3, 7.3, 'Checkouts', WM_CHECKOUT);

  zone(17, 52.7, 16.6, 4.9, 'Restrooms', WM_RESTROOM);

  zone(36, 52, 15.3, 5.6, 'Customer Service', WM_SERVICE);

  zonePoly([[61.6, 43.6], [65.3, 43.3], [65.3, 53.4], [53.4, 53.4], [53.4, 48.4], [58.3, 48.4], [58.3, 48.2]], 'Bank', WM_BANK);

  zonePoly([[50.6, 49], [51.2, 45.9], [53, 43.7], [55.6, 43.1], [58.3, 44.1], [58.3, 48.4], [53.4, 48.4], [53.4, 49]], 'Floral', WM_COLORS['Outdoor & Garden'], 'Outdoor & Garden');

  zone(72.6, 37.8, 23, 2.9, 'Produce', WM_COLORS['Fresh Produce'], 'Fresh Produce');
  zone(66, 40.7, 29.6, 16.9, '', WM_COLORS['Fresh Produce'], 'Fresh Produce');

  // checkout lanes, and the self-checkout kiosks between the two banks
  for (const x of [18.6, 21.2, 23.8, 26.3, 28.8, 38.6, 41, 43.8, 46.3, 49]) zone(x, 45.5, 1.35, 5.5, '', WM_CHECKOUT);
  for (const x of [31.1, 35.8]) {
    zone(x, 45.6, 1.1, 2.2, '', WM_CHECKOUT);
    zone(x, 48.9, 1.1, 2.1, '', WM_CHECKOUT);
  }

  /* ---------- aisles, numbered as the plan numbers them (there is no 12) ---- */
  const aisle = (n: number, x: number, y0: number, y1: number) =>
    elements.push({ type: 'aisle', shape: 'polyline', geometry: [[x, y0], [x, y1]], label: `Aisle ${n}` });
  aisle(1, 68, 16, 30.6);
  aisle(2, 64.1, 16, 30.6);
  aisle(3, 60.3, 16, 34.6);
  aisle(4, 56.4, 16, 34.6);
  aisle(5, 52.6, 16, 41.5);
  aisle(6, 48.7, 16, 41.5);
  aisle(7, 44.9, 16, 41.5);
  aisle(8, 41, 16, 41.5);
  aisle(9, 37.2, 16, 41.5);
  aisle(10, 33.3, 16, 41.5);
  aisle(11, 29.2, 16, 41.5);
  aisle(13, 18.5, 10, 41.5);
  aisle(14, 14.2, 10, 41.5);
  aisle(15, 10.3, 10, 41.5);
  aisle(16, 6.4, 11.2, 33.2);
  aisle(17, 2.7, 11.2, 36.5);

  // doors + points of interest — created AFTER the areas so the markers (and
  // their labels) sit on top and stay selectable
  elements.push({ type: 'entrance', shape: 'point', geometry: { x: 61.6, y: 60.5 }, label: 'Main Entrance' });
  elements.push({ type: 'entrance', shape: 'point', geometry: { x: 84.3, y: 56.9 }, label: 'Market Entrance' });
  elements.push({ type: 'poi', shape: 'point', geometry: { x: 1.2, y: 44.3 }, label: 'Drive-Up Pharmacy' });

  /* ---------- shelves: EVERY shelf is one titled group --------------------- */
  // [label, category, centre x, centre y, run length, depth, rotation, face, height]
  // A run is a long rect — its width runs along the shelf and its rotation
  // turns it (a vertical run is rot 90, the way the editor's rotate tool makes
  // one), the frame the app's shelf logic is written in. `face` is the side
  // shoppers stand on (N/S/E/W, a diagonal like SW, or C for the middle of a
  // double-sided gondola): the group's pin goes a quarter-depth in from it.
  const groups: { label: string; cat: string; cx: number; cy: number; len: number; depth: number; rot: number; face: string; height?: number }[] = [];
  const g = (label: string, cat: string, cx: number, cy: number, len: number, depth: number, rot: number = 0, face: string = 'C', height?: number) =>
    groups.push({ label, cat, cx, cy, len, depth, rot, face, height });

  // Dairy — the yellow corner: two wall coolers and an island
  g('Milk & Cream', 'Dairy & Cheese', 9.75, 1.25, 15.5, 1, 0, 'S', 2.2);
  g('Yogurt & Cheese', 'Dairy & Cheese', 1.25, 8.6, 13.4, 0.9, 90, 'E', 2.2);
  g('Butter, Eggs & Cream', 'Dairy & Cheese', 10.85, 6.5, 11.1, 1.8, 0);
  g('Ground Meat & Pork', 'Meat & Seafood', 32.1, 6.15, 10.6, 1.3, 0, 'S', 2.2);
  g('Steaks & Roasts', 'Meat & Seafood', 42.8, 6.15, 10.6, 1.3, 0, 'S', 2.2);
  g('Chicken & Turkey', 'Meat & Seafood', 53.4, 6.15, 10.6, 1.3, 0, 'S', 2.2);
  g('Service Meat & Seafood', 'Meat & Seafood', 66.6, 5.8, 13.6, 1.2, 0, 'S', 2.2);
  g('Family Pack Meat', 'Meat & Seafood', 36.95, 11.1, 11.3, 2, 0, 'C', 1.3);
  g('Chicken Cuts & Wings', 'Meat & Seafood', 51.75, 11.1, 11.3, 2, 0, 'C', 1.3);
  g('Seafood & Shellfish', 'Meat & Seafood', 63.9, 11.1, 6.2, 2, 0, 'C', 1.3);

  // Deli + Bakery — the run down the right: the counter, the diagonal corner, the wall strip
  g('Deli Counter', 'Deli & Cheese', 80.25, 5.85, 6.3, 1.1, 0, 'S', 1.1);
  g('Deli Cases', 'Deli & Cheese', 85.9, 7.75, 5.2, 1, 42.6, 'SW', 2.2);
  g('Sliced Meats & Cheese', 'Deli & Cheese', 88.1, 12.8, 5, 1, 90, 'W', 2.2);
  g('Bakery Bread & Rolls', 'Bakery', 88.1, 19.3, 7.6, 1, 90, 'W', 2.2);
  g('Donuts, Cakes & Pastries', 'Bakery', 90.05, 25.05, 4.5, 1, 45, 'SW', 2.2);

  // Salad bar and bulk foods
  g('Salad Bar', 'Fresh Produce', 83.1, 33.9, 8.6, 2.4, 75, 'W', 1.2);
  g('Bulk Foods', 'Pantry', 91.75, 33, 9.6, 1.5, 90, 'W', 2.2);

  // Produce — the wall (angled top, straight bottom), two racks, the tables;
  // the coffee bar and the floral nook
  g('Lettuce & Spinach', 'Fresh Produce', 92.7, 40.45, 5.5, 1.3, 52, 'SW', 2.2);
  g('Fresh Juices & Cut Fruit', 'Drinks', 92.8, 47.25, 7.5, 1.3, 90, 'W', 2.2);
  g('Potatoes & Onions', 'Fresh Produce', 66.2, 36.85, 14.4, 1.3, 315, 'SE');
  g('Herbs & Aromatics', 'Fresh Produce', 70, 40, 12, 1.3, 322, 'SE');
  g('Melons & Citrus', 'Fresh Produce', 73.95, 44.7, 2.9, 2.6, 0, 'C', 1.2);
  g('Berries & Grapes', 'Fresh Produce', 79.2, 41.95, 4.2, 2.1, 0, 'S', 1.2);
  g('Apples & Pears', 'Fresh Produce', 89.9, 44.55, 2.9, 2.8, 90, 'N', 1.2);
  g('Tomatoes & Peppers', 'Fresh Produce', 85.5, 46.6, 3.4, 3.4, 45, 'SW', 1.2);
  g('Broccoli, Cauliflower & Vegetables', 'Fresh Produce', 77.2, 50.7, 4.6, 4.2, 90, 'E', 1.2);
  g('Root Vegetables', 'Fresh Produce', 83.85, 51.55, 4.5, 4.1, 0, 'S', 1.2);
  g('Mushrooms & Corn', 'Fresh Produce', 72.3, 51.85, 3, 2.9, 0, 'W', 1.2);
  g('Avocados & Exotics', 'Fresh Produce', 70.9, 47.5, 2.8, 2.6, 0, 'C', 1.2);
  g('Coffee & Smoothie Bar', 'Drinks', 88.9, 53.7, 5.6, 1.2, 100, 'W', 1.1);
  g('Floral', 'Outdoor & Garden', 54.8, 44, 5.2, 1, 0, 'S', 1.1);

  // Health & Beauty — the wall shelf and two gondolas (aisles 16–17)
  g('Cosmetics & Beauty', 'Personal Care', 1.2, 27.15, 19.5, 0.8, 90, 'E', 2.2);
  g('Hair & Skin Care', 'Personal Care', 4.5, 22, 21.6, 1.3, 90);
  g('Oral Care & Deodorant', 'Personal Care', 8.35, 22, 21.6, 1.3, 90);

  /** A vertical run split top→bottom into equal titled groups. */
  const column = (cx: number, y0: number, y1: number, list: [string, string][], face: string = 'C', depth: number = 1.3, height?: number) => {
    const len = +((y1 - y0) / list.length).toFixed(3);
    list.forEach(([label, cat], i) => g(label, cat, cx, +(y0 + (i + 0.5) * len).toFixed(3), len, depth, 90, face, height));
  };

  // the greeting-cards gondola (aisle 15) and its neighbour (aisle 13–14)
  column(12.25, 10, 41.5, [
    ['Greeting Cards', 'Celebrate'],
    ['Party & Celebrate', 'Celebrate'],
    ['Books & Magazines', 'Books & Media'],
    ['Arts & Crafts', 'Arts & Crafts'],
  ]);
  column(16.1, 10, 41.5, [
    ["Men's", 'Mens'],
    ["Ladies'", 'Ladies'],
    ['Boys', 'Boys'],
    ['Girls', 'Girls'],
    ['Shoes', 'Shoes'],
  ]);

  // Frozen — two cooler walls with the wide frozen aisle between them; the doors face it
  column(21.1, 10, 40.9, [
    ['Frozen Pizza & Meals', 'Frozen'],
    ['Ice Cream & Novelties', 'Frozen'],
    ['Frozen Breakfast & Bread', 'Frozen'],
  ], 'E', 1.9, 2.2);

  // Frozen — two cooler walls with the wide frozen aisle between them; the doors face it
  column(26.7, 10, 40.9, [
    ['Frozen Vegetables & Fruit', 'Frozen'],
    ['Frozen Meat & Seafood', 'Frozen'],
    ['Frozen Family Meals', 'Frozen'],
  ], 'W', 1.9, 2.2);

  /** A double-sided gondola: a west run facing the aisle on its left and an
   *  east run facing the aisle on its right, each side with its own groups. */
  const gondola = (cx: number, y0: number, y1: number, west: [string, string][], east: [string, string][]) => {
    const side = (list: [string, string][], x: number, face: string) => {
      const len = +((y1 - y0) / list.length).toFixed(3);
      list.forEach(([label, cat], k) => g(label, cat, x, +(y0 + (k + 0.5) * len).toFixed(3), len, 0.65, 90, face));
    };
    side(west, +(cx - 0.325).toFixed(3), 'W');
    side(east, +(cx + 0.325).toFixed(3), 'E');
  };
  // Centre aisles 1–11. The right-hand runs step shorter toward Produce,
  // exactly as the plan draws them. [centre x, from y, to y, west, east]
  gondola(31.4, 16, 41.5, [
    ['Hardware & Fasteners', 'Tools & Hardware'],
    ['Seasonal Décor', 'Seasonal'],
    ['Patio & Garden', 'Outdoor & Garden'],
  ], [
    ['Tools & Hardware', 'Tools & Hardware'],
    ['Auto Accessories', 'Auto Accessories'],
    ['Motor Oil & Car Care', 'Auto Care'],
  ]);
  gondola(35.25, 16, 41.5, [
    ['Camping & Outdoors', 'Sports & Outdoors'],
    ['Sports & Fitness', 'Sports & Outdoors'],
    ['Home Office & School', 'Home Office'],
  ], [
    ['Batteries & Accessories', 'Electronics'],
    ['Computers & Mobile', 'Electronics'],
    ['TV & Audio', 'Electronics'],
  ]);
  gondola(39.1, 16, 41.5, [
    ['Ride-Ons & Outdoor Toys', 'Toys & Games'],
    ['Games & Puzzles', 'Toys & Games'],
    ['Toys', 'Toys & Games'],
  ], [
    ['Food Storage & Containers', 'Kitchen & Dining'],
    ['Dinnerware & Drinkware', 'Kitchen & Dining'],
    ['Seasonal & Holiday', 'Seasonal'],
  ]);
  gondola(42.95, 16, 41.5, [
    ['Storage & Organization', 'Home & Bedding'],
    ['Bath & Towels', 'Home & Bedding'],
    ['Bedding', 'Home & Bedding'],
  ], [
    ['Small Appliances', 'Kitchen & Dining'],
    ['Kitchen Tools & Gadgets', 'Kitchen & Dining'],
    ['Cookware & Bakeware', 'Kitchen & Dining'],
  ]);
  gondola(46.8, 16, 41.5, [
    ['Baby Bath & Care', 'Baby'],
    ['Formula & Baby Food', 'Baby'],
    ['Diapers & Wipes', 'Baby'],
  ], [
    ['Pet Supplies', 'Pet Care'],
    ['Cat Food & Litter', 'Pet Care'],
    ['Dog Food & Treats', 'Pet Care'],
  ]);
  gondola(50.65, 16, 41.5, [
    ['Cleaners & Air Care', 'Paper & Cleaning'],
    ['Dish & Dishwasher', 'Paper & Cleaning'],
    ['Laundry & Fabric Care', 'Paper & Cleaning'],
  ], [
    ['Paper Plates & Cups', 'Paper & Cleaning'],
    ['Paper Towels & Bath Tissue', 'Paper & Cleaning'],
    ['Trash Bags & Food Storage', 'Paper & Cleaning'],
  ]);
  gondola(54.5, 16, 41.5, [
    ['Iced Tea & Lemonade', 'Drinks'],
    ['Water & Sports Drinks', 'Drinks'],
    ['Soda & Energy Drinks', 'Drinks'],
  ], [
    ['Spices & Extracts', 'Pantry'],
    ['Oils & Cooking Sprays', 'Pantry'],
    ['Peanut Butter & Spreads', 'Pantry'],
  ]);
  gondola(58.35, 16, 34.6, [
    ['Baking, Flour & Sugar', 'Pantry'],
    ['Condiments & Sauces', 'Pantry'],
  ], [
    ['Tomatoes, Broth & Chili', 'Pantry'],
    ['Pasta & Noodles', 'Pantry'],
  ]);
  gondola(62.2, 16, 34.6, [
    ['Canned Vegetables & Fruit', 'Pantry'],
    ['Canned Soup & Meals', 'Pantry'],
  ], [
    ['Coffee', 'Breakfast & Coffee'],
    ['Tea & Hot Cocoa', 'Breakfast & Coffee'],
  ]);
  gondola(66.05, 16, 30.6, [
    ['Oatmeal & Breakfast', 'Breakfast & Coffee'],
    ['Cereal', 'Breakfast & Coffee'],
  ], [
    ['Cookies & Crackers', 'Snacks & Candy'],
    ['Snack Cakes & Bars', 'Snacks & Candy'],
  ]);
  gondola(69.9, 16, 30.6, [
    ['Tortilla Chips & Salsa', 'Snacks & Candy'],
    ['Chips & Pretzels', 'Snacks & Candy'],
  ], [
    ['Candy & Chocolate', 'Snacks & Candy'],
    ['Nuts, Jerky & Trail Mix', 'Snacks & Candy'],
  ]);

  // Pharmacy counter, then wine & beer in the corner
  g('Pharmacy', 'Pharmacy', 3.55, 40.45, 6.4, 0.8, 50, 'NE', 1.1);
  g('Beer', 'Adult Beverages', 1.45, 56.5, 9, 1.3, 90, 'E', 2.2);
  g('Wine', 'Adult Beverages', 7.3, 54.75, 8.1, 1.2, 90);
  g('Spirits', 'Adult Beverages', 10.5, 54.5, 8.8, 1.2, 90);
  g('Chilled Wine & Seltzer', 'Adult Beverages', 9.25, 60.75, 7.1, 0.9, 0, 'N', 2.2);

  for (const gr of groups) {
    elements.push({
      type: 'shelf',
      shape: 'rect',
      geometry: { x: +(gr.cx - gr.len / 2).toFixed(3), y: +(gr.cy - gr.depth / 2).toFixed(3), w: gr.len, h: gr.depth, rot: gr.rot },
      label: gr.label,
      color: WM_COLORS[gr.cat], // the department's colour: shelves, area and chip agree
      meta: JSON.stringify({
        department: gr.cat,
        planWidth: Math.round(Math.min(6, Math.max(1, gr.len)) * 10) / 10,
        ...(gr.height ? { height: gr.height } : {}),
      }),
    });
  }

  /* ---------- catalogue: food pools with variants, GM as-is --------------- */
  const allCats = [...WM_FOOD_CATS, ...WM_GM_CATS];
  const products: { name: string; category: string; brand: string; image?: string }[] = [];
  const poolByCat: Record<string, number[]> = {};
  for (const c of allCats) {
    poolByCat[c.name] = [];
    const gm = WM_GM_CATS.includes(c);
    for (const base of c.items) {
      for (const v of gm ? [''] : WM_VARIANTS) {
        poolByCat[c.name].push(products.length);
        products.push({ name: base + v, category: c.name, brand: BRANDS[products.length % BRANDS.length], image: PHOTOS[base] ?? '' });
      }
    }
  }

  /* ---------- stock: every item lives in its section's group --------------- */
  // A shopper searching any catalog item must land in a group — an item with
  // no facing lists as "out of stock" in the viewer. Each category's full
  // pool is split evenly across its groups: the first item carries the
  // group's ONE map pin, the rest are planogram-only facings spread along the
  // shelf and staggered across the three levels.
  const locations: Spec['locations'] = [];
  const groupsOfCat: Record<string, number> = {};
  for (const gr of groups) groupsOfCat[gr.cat] = (groupsOfCat[gr.cat] ?? 0) + 1;
  const catGroupIdx: Record<string, number> = {};
  /** A point on a run: `along` (0..1) of its length, `across` (0..1) of its depth, in the rect's own frame. */
  const onRun = (gr: { cx: number; cy: number; len: number; depth: number; rot: number }, along: number, across: number) => {
    const a = (gr.rot * Math.PI) / 180;
    const dx = (along - 0.5) * gr.len;
    const dy = (across - 0.5) * gr.depth;
    return {
      x: +(gr.cx + dx * Math.cos(a) - dy * Math.sin(a)).toFixed(3),
      y: +(gr.cy + dx * Math.sin(a) + dy * Math.cos(a)).toFixed(3),
    };
  };
  const FACE: Record<string, [number, number]> = { N: [0, -1], S: [0, 1], E: [1, 0], W: [-1, 0], NE: [1, -1], SW: [-1, 1], SE: [1, 1] };
  /** Where a run's group pin sits across its depth. A pin in the middle of a
   *  run is as near one long edge as the other and would anchor on an
   *  arbitrary one, so it goes a quarter-depth in from the face shoppers
   *  stand on. A double-sided gondola keeps the middle: its route then ends on
   *  the side the shopper arrives from. */
  const across = (gr: { face: string; rot: number }) => {
    if (gr.face === 'C') return 0.5;
    // the run's own top edge, turned by its rotation: which world side it faces
    const a = (gr.rot * Math.PI) / 180;
    const [wx, wy] = FACE[gr.face];
    return Math.sin(a) * wx - Math.cos(a) * wy > 0 ? 0.25 : 0.75;
  };
  for (const gr of groups) {
    const pool = poolByCat[gr.cat];
    const pinSpan = Math.round(Math.min(6, Math.max(2, gr.len)) * 10) / 10;
    const at = across(gr);
    // this group's even share of the category's catalogue (earlier groups
    // absorb the remainder items)
    const gi = catGroupIdx[gr.cat] ?? 0;
    catGroupIdx[gr.cat] = gi + 1;
    const total = groupsOfCat[gr.cat];
    const share = Math.floor(pool.length / total);
    const start = gi * share + Math.min(gi, pool.length % total);
    const mine = pool.slice(start, start + share + (gi < pool.length % total ? 1 : 0));
    // the group pin — ONE per group, spanning the group's plan length
    locations.push({ product: mine[0] ?? pool[gi % pool.length], ...onRun(gr, 0.5, at), level: 2, w: 1, pinW: pinSpan, pinH: 0.3, groupPin: 1 });
    const n = Math.max(1, mine.length - 1);
    mine.slice(1).forEach((p, j) => {
      locations.push({ product: p, ...onRun(gr, (j + 0.5) / n, at), level: (j % 3) + 1, w: 1, pinW: 0.3, groupOnly: 1 });
    });
  }

  return {
    slug: 'walmart-example', name: 'Walmart Example', address: '1 Supercenter Way',
    description:
      'Big-box example traced from the reference floor plan: every area is a department in its own colour and every shelf one titled group — the map shows ONE pin per group, the items live only inside its planogram. The centre gondolas are double-sided, each side with its own groups.',
    hours: '6am–11pm daily', floorName: 'Main floor', w: WW, h: WH,
    elements, categories: allCats, products, locations, skuPrefix: 'WMX', skuPad: 6, layoutVersion: 3,
  };
}

/* ═══════════════════════════════════════════════════════════════════════════
   Home Depot Example — parity with backend/scripts/demo-specs.mjs
   homeDepotSpec(): the same floor plan, catalogue and group stocking, expressed
   for D1. Written by a generator; edit the layout, not this.
   ═══════════════════════════════════════════════════════════════════════════ */

const HD_W = 155;
const HD_H = 73.4;

/** The areas that hold no products. */
const HD_CHECKOUT = '#8b84b8'; // lavender checkout lanes
const HD_RESTROOM = '#2d809d'; // teal
const HD_SERVICE = '#9aa0a6'; // service desks grey
const HD_RENTAL = '#f0a04b'; // Tool Rental, the plan's orange

/** Pack sizes each item comes in — they share the item's photo. */
const HD_VARIANTS: string[] = ['', ' 2-Pack', ' Contractor Pack', ' Value Pack'];

const HD_CATS: SpecCat[] = [
  { name: 'Power Tools', color: '#d64550', icon: '🪚', items: ['Cordless Drill Kit 18V', 'Circular Saw 185mm', 'Impact Driver 18V', 'Oscillating Multi-Tool', 'Angle Grinder 115mm', 'Reciprocating Saw', 'Rotary Hammer SDS', 'Belt Sander 75mm', 'Orbital Sander 125mm', 'Nail Gun 16ga'] },
  { name: 'Hand Tools', color: '#9b6ede', icon: '🔧', items: ['Claw Hammer 16oz', 'Screwdriver Set 12pc', 'Adjustable Wrench 250mm', 'Pliers Set 3pc', 'Tape Measure 8m', 'Utility Knife', 'Spirit Level 600mm', 'Socket Set 40pc', 'Hex Key Set Metric', 'Stud Finder'] },
  { name: 'Paint', color: '#ef7d3a', icon: '🎨', items: ['Interior Paint 5L Eggshell', 'Exterior Paint 5L Satin', 'Primer Undercoat 3.8L', 'Wood Stain 946ml', 'Roller Frame 230mm', 'Roller Covers 3pc', 'Brush Set 3pc', 'Painter Tape 50m', 'Drop Cloth 3.6×2.7m', 'Paint Tray Kit'] },
  { name: 'Lumber', color: '#b5803f', icon: '🪵', items: ['Stud 45×90×2400mm', 'Plywood Sheet 18mm', 'MDF Board 12mm', 'Decking Board 3600mm', 'Fence Panel 1800mm', 'Dado Rail 2400mm', 'Architrave Set 2400mm', 'OSB Sheet 11mm', 'Plasterboard 12.5mm', 'Cedar Post 2400mm'] },
  { name: 'Plumbing', color: '#3f8fd6', icon: '🚰', items: ['PVC Pipe 32mm 3m', 'Copper Pipe 15mm 2m', 'Pipe Elbow 32mm', 'Ball Valve 15mm', 'Tap Washer Assortment', 'Bottle Trap 40mm', 'Toilet Fill Valve', 'Rain Shower Head', 'Hose Bib 20mm', 'Pipe Wrench 350mm'] },
  { name: 'Electrical', color: '#e3a93b', icon: '⚡', items: ['Twin & Earth Cable 10m', 'Conduit 20mm 2m', 'Double Socket Outlet', 'Light Switch Plate', 'Junction Box IP65', 'Circuit Breaker 20A', 'LED Downlight 9W', 'Wireless Doorbell Kit', 'Extension Reel 25m', 'Digital Multimeter'] },
  { name: 'Lighting', color: '#f6e27a', icon: '💡', items: ['LED Shop Light 1.2m', 'Pendant Lamp Kit', 'Ceiling Fan 1200mm', 'Track Light 3-head', 'Under-Cabinet Strip 600mm', 'Motion Sensor Light', 'Portable Work Light 20W', 'Smart Bulb 2-pack', 'Flood Light 30W', 'Vanity Bar 4-light'] },
  { name: 'Appliances', color: '#c9ced4', icon: '🧺', items: ['Dishwasher 600mm', 'Refrigerator 500L', 'Washer 8kg', 'Dryer 7kg', 'Rangehood 600mm', 'Electric Oven 600mm', 'Induction Cooktop 4-zone', 'Microwave 30L', 'Chest Freezer 200L', 'Portable AC 9000BTU'] },
  { name: 'Hardware', color: '#c263d5', icon: '🔩', items: ['Wood Screws 4×40 200pc', 'Masonry Anchors 100pc', 'Cabinet Hinge Pair', 'Door Handle Set', 'Hasp & Staple 150mm', 'Padlock 50mm', 'Drawer Slides Pair', 'Gate Hinge Set', 'Turnbuckle M8', 'Eye Bolt M8 4pc'] },
  { name: 'Storage & Organization', color: '#3ba58f', icon: '🗄️', items: ['Steel Shelving 5-tier', 'Plastic Tote 45L', 'Tool Box 480mm', 'Stackable Bin 4-pack', 'Garage Cabinet Steel', 'Pegboard 600×900', 'Crate 60L Foldable', 'Ceiling Storage Rack'] },
  { name: 'Lawn & Garden', color: '#55b86a', icon: '🌱', items: ['Garden Hose 20m', 'Oscillating Sprinkler', 'Petrol Lawn Mower', 'Hedge Trimmer 550mm', 'Potting Mix 40L', 'Planter Pot 300mm', 'Garden Trowel', 'Pruning Shears', 'Wheelbarrow 90L', 'Grass Seed 2kg'] },
  { name: 'Grills & Outdoor', color: '#8a4a2c', icon: '🔥', items: ['Gas BBQ 4-Burner', 'Charcoal Kettle 570mm', 'Electric Smoker', 'BBQ Tool Set 3pc', 'Propane Tank 9kg', 'Outdoor Pizza Oven', 'Steel Fire Pit', 'Gas Patio Heater', 'Rotomold Cooler 28L', 'Gazebo 3×3m'] },
  { name: 'Concrete', color: '#9ba39c', icon: '🧱', items: ['Cement Bag 25kg', 'Mortar Mix 20kg', 'Concrete Mix 20kg', 'Post Crete 20kg', 'Self-Levelling Compound 20kg', 'Paver Base Sand 20kg', 'Render Mix 20kg', 'Crack Filler 1L'] },
  { name: 'Roofing', color: '#627d93', icon: '🏚️', items: ['Corrugated Sheet 2400mm', 'Ridge Cap Steel', 'Gutter 3m', 'Downpipe 2m', 'Gutter Brackets 10pc', 'Roofing Screws 100pc', 'Roof Felt 10m Roll', 'Soffit Vent 100mm'] },
  { name: 'Flooring', color: '#c47f6b', icon: '🧹', items: ['Laminate Planks 2.2m²', 'Vinyl Roll 3m', 'Engineered Oak 1.5m²', 'Tile Backer Board', 'Floor Underlay 10m²', 'Carpet Tiles 20pc', 'Floor Scraper 200mm', 'Skirting 2400mm'] },
  { name: 'Safety & Workwear', color: '#c5d834', icon: '⛑️', items: ['Hard Hat', 'Safety Goggles', 'Leather Work Gloves', 'Hi-Vis Vest', 'Ear Defenders', 'Dust Mask FFP2 5pc', 'Steel Toe Boots', 'Gel Knee Pads', 'First Aid Kit 60pc', 'Fall Arrest Harness'] },
  { name: 'Doors & Windows', color: '#7a7ee0', icon: '🚪', items: ['Interior Door 800mm', 'Exterior Door 900mm', 'Door Frame Kit', 'Window 900×600', 'Screen Door 800mm', 'Door Closer', 'Threshold Strip 900mm', 'Weather Strip Roll'] },
  { name: 'Kitchens & Bath', color: '#d9b47a', icon: '🛁', items: ['Sink Mixer Chrome', 'Vanity Basin 600mm', 'Pull-out Kitchen Tap', 'Towel Rail Chrome', 'Shower Screen 900mm', 'Bath Panel 1700mm', 'Close-Coupled WC', 'Cabinet Pulls 10pc'] },
  { name: 'Seasonal', color: '#e5639f', icon: '🎄', items: ['Fairy Lights 20m', 'Christmas Tree 180cm', 'Halloween Pumpkin Decor', 'Snow Shovel', 'De-Icer Salt 10kg', 'Leaf Blower', 'Gazebo Side Panel', 'Advent Calendar'] },
];

/** One colour per department: it fills the department's shelves, tints its
 *  area and colours its category chip — the categories are the source. */
const HD_COLORS: Record<string, string> = Object.fromEntries(HD_CATS.map((c) => [c.name, c.color]));

export function homeDepotSpec(): Spec {
  const elements: SpecEl[] = [];

  /* ---------- walls: the plan's outline, then its partitions --------------- */
  const wall = (pts: [number, number][], height?: number) =>
    elements.push({
      type: 'wall', shape: 'polyline', label: '', geometry: pts,
      ...(height ? { meta: JSON.stringify({ height }) } : {}),
    });
  // The plan's outline, broken where its doors are: four fire exits on the back wall, one
  // on each of the other three, the Garden Center's own exit — and the main entrance,
  // an open gap in the front wall. The Tool Rental annex stands on the front wall too,
  // open to the store at both of its ends.
  wall([[34.4, 0.3], [52.2, 0.3]]);
  wall([[55.2, 0.3], [71.9, 0.3]]);
  wall([[77.7, 0.3], [80.9, 0.3]]);
  wall([[92.2, 0.3], [95.2, 0.3]]);
  wall([[129.4, 0.3], [154.7, 0.3], [154.7, 28.9]]);
  wall([[154.7, 31.9], [154.7, 66.3], [131.6, 66.3]]);
  wall([[128.6, 66.3], [112.8, 66.3]]);
  wall([[109.8, 66.3], [101.7, 66.3]]);
  wall([[96, 66.3], [79.9, 66.3]]);
  wall([[75.2, 66.3], [65.6, 66.3]]);
  wall([[59.6, 66.3], [19.8, 66.3]]);
  // the Garden Center's wall, with the garden gate where the cross-aisle reaches it; the
  // unlabelled room in the notch; the restrooms. Partitions are low.
  wall([[16.8, 66.3], [0.3, 66.3], [0.3, 20.9], [34.4, 20.9], [34.4, 0.3]]);
  wall([[75.2, 66.3], [74.9, 73.1], [101.7, 73.1], [101.7, 66.3]]);
  wall([[42.3, 66.3], [42.3, 47]]);
  wall([[42.3, 41.5], [42.3, 20.9]]);
  wall([[47.7, 0.3], [47.7, 20.9]], 2.6);
  wall([[42.3, 20.9], [44.3, 20.9]], 2.6);
  wall([[46.5, 20.9], [47.7, 20.9]], 2.6);
  wall([[71.9, 0.3], [71.9, 5.9], [73.9, 5.9]], 2.6);
  wall([[75.6, 5.9], [77.7, 5.9], [77.7, 0.3]], 2.6);

  /* ---------- department areas: each the colour of the department it holds -- */
  // The plan's white blocks. A rect's name draws at its centre and the gondolas
  // cover these, so a block is two rects of one colour: the tint over its
  // shelves, then its name on the open floor beside it. An area records the
  // department it holds (meta.department), which keeps its shelves from being
  // badged with it again.
  const zone = (x: number, y: number, w: number, h: number, label: string, color: string, department: string = label) =>
    elements.push({ type: 'zone', shape: 'rect', geometry: { x, y, w, h, rot: 0 }, label, color, meta: JSON.stringify({ department }) });
  zone(49.1, 9.3, 16.5, 15.7, '', HD_COLORS['Electrical'], 'Electrical');

  zone(49.1, 3.2, 16.5, 5.8, 'Electrical & Lighting', HD_COLORS['Electrical'], 'Electrical');
  zone(66.4, 9.3, 11.7, 15.7, '', HD_COLORS['Storage & Organization'], 'Storage & Organization');

  zone(66.4, 3.2, 11.7, 5.8, 'Flooring & Storage', HD_COLORS['Storage & Organization'], 'Storage & Organization');
  zone(78.6, 9.3, 3.3, 15.7, '', HD_COLORS['Doors & Windows'], 'Doors & Windows');
  zone(78.6, 3.2, 3.3, 5.8, '', HD_COLORS['Doors & Windows'], 'Doors & Windows');

  zone(82.6, 9.3, 21.1, 15.7, 'Kitchen Showroom', HD_COLORS['Kitchens & Bath'], 'Kitchens & Bath');
  zone(104.3, 3.7, 12, 21.3, '', HD_COLORS['Kitchens & Bath'], 'Kitchens & Bath');

  zone(104.3, 25, 12, 3.4, 'Kitchen & Bath', HD_COLORS['Kitchens & Bath'], 'Kitchens & Bath');
  zone(117.1, 3.7, 12.2, 21.3, '', HD_COLORS['Lumber'], 'Lumber');

  zone(117.1, 25, 12.2, 3.4, 'Lumber', HD_COLORS['Lumber']);
  zone(130.3, 3.7, 21, 13.8, '', HD_COLORS['Doors & Windows'], 'Doors & Windows');

  zone(130.3, 25, 21, 3.4, 'Doors & Windows', HD_COLORS['Doors & Windows']);
  zone(134.1, 18.4, 12.8, 6.7, '', HD_SERVICE, 'Lumber');
  zone(46.4, 28.6, 14.5, 13.1, '', HD_COLORS['Electrical'], 'Electrical');

  zone(46.4, 25, 14.5, 3.4, 'Electrical & Lighting', HD_COLORS['Electrical'], 'Electrical');
  zone(46.4, 46.6, 14.5, 9.4, '', HD_COLORS['Lawn & Garden'], 'Lawn & Garden');

  zone(46.4, 41.7, 14.5, 4.9, 'Lawn Equipment', HD_COLORS['Lawn & Garden'], 'Lawn & Garden');
  zone(64.3, 28.6, 3.1, 27.4, '', HD_COLORS['Lighting'], 'Lighting');

  zone(63.6, 56.3, 3.8, 3.9, 'Lightbulbs', HD_COLORS['Lighting'], 'Lighting');
  zone(67.6, 28.6, 11.7, 8.8, '', HD_SERVICE, 'Flooring');
  zone(67.6, 43, 11.7, 13, '', HD_COLORS['Flooring'], 'Flooring');

  zone(67.6, 56.3, 11.7, 3.9, 'Flooring', HD_COLORS['Flooring']);
  zone(79.7, 28.6, 12, 27.4, '', HD_COLORS['Paint'], 'Paint');

  zone(79.7, 56.3, 12, 3.9, 'Paint', HD_COLORS['Paint']);
  zone(92.4, 28.6, 12.3, 27.4, '', HD_COLORS['Plumbing'], 'Plumbing');

  zone(92.4, 56.3, 12.3, 3.9, 'Plumbing', HD_COLORS['Plumbing']);
  zone(105.4, 28.6, 7.6, 27.4, '', HD_COLORS['Hardware'], 'Hardware');

  zone(105.4, 56.3, 7.6, 3.9, 'Hardware', HD_COLORS['Hardware']);
  zone(113.4, 28.6, 7.7, 27.4, '', HD_COLORS['Power Tools'], 'Power Tools');

  zone(113.4, 56.3, 7.7, 3.9, 'Tool Corral', HD_COLORS['Power Tools'], 'Power Tools');
  zone(121.7, 28.6, 11.7, 27.4, '', HD_COLORS['Lumber'], 'Lumber');

  zone(121.7, 56.3, 11.7, 3.9, 'Lumber', HD_COLORS['Lumber']);
  zone(134, 28.6, 9.1, 34.4, '', HD_COLORS['Doors & Windows'], 'Doors & Windows');
  zone(134, 63.3, 9.1, 2.9, '', HD_COLORS['Doors & Windows'], 'Doors & Windows');
  zone(143.7, 28.6, 7.6, 34.4, '', HD_COLORS['Concrete'], 'Concrete');

  zone(143.7, 63.3, 7.6, 2.9, 'Concrete', HD_COLORS['Concrete']);
  zone(67.6, 60.5, 11.7, 4.8, '', HD_SERVICE);

  zone(79.9, 60.5, 12, 4.8, 'Appliances', HD_COLORS['Appliances']);
  zone(101.7, 60.5, 17.7, 4.8, 'Checkouts', HD_CHECKOUT);
  zone(120.3, 60.5, 12, 4.8, '', HD_SERVICE);

  zone(74.9, 66.6, 26.8, 6.5, 'Tool Rental', HD_RENTAL);
  zone(71.9, 0.3, 5.8, 5.6, 'Restrooms', HD_RESTROOM);
  zone(0.3, 20.9, 42, 45.4, '', HD_COLORS['Lawn & Garden'], 'Lawn & Garden');

  zone(6, 33, 30, 6, 'Garden Center', HD_COLORS['Lawn & Garden'], 'Lawn & Garden');

  // the checkout lanes in front of the aisles' east end
  for (const x of [103.2, 105.8, 108.4, 111, 113.6, 116.2]) zone(x, 60.9, 1.35, 4, '', HD_CHECKOUT);

  /* ---------- aisles, numbered as the plan numbers them (there is no 36) ---- */
  const aisle = (n: number, x: number, y0: number, y1: number) =>
    elements.push({ type: 'aisle', shape: 'polyline', geometry: [[x, y0], [x, y1]], label: `Aisle ${n}` });
  aisle(35, 51.2, 9.3, 25);
  aisle(34, 55.4, 9.3, 25);
  aisle(33, 59.6, 9.3, 25);
  aisle(32, 63.85, 9.3, 25);
  aisle(31, 67.85, 9.3, 25);
  aisle(30, 71.8, 9.3, 25);
  aisle(29, 76.1, 9.3, 25);
  aisle(28, 80.25, 9.3, 25);
  aisle(27, 105.75, 3.7, 25);
  aisle(26, 108.85, 3.7, 25);
  aisle(25, 111.95, 3.7, 25);
  aisle(24, 115.1, 3.7, 25);
  aisle(23, 119.85, 3.7, 25);
  aisle(22, 126.15, 3.7, 25);
  aisle(21, 134.8, 3.7, 17.5);
  aisle(20, 145.45, 3.7, 17.5);
  aisle(37, 48.2, 28.6, 41.7);
  aisle(38, 51.8, 28.6, 41.7);
  aisle(39, 55.45, 28.6, 41.7);
  aisle(40, 59.1, 28.6, 41.7);
  aisle(41, 48.2, 46.6, 56);
  aisle(42, 51.8, 46.6, 56);
  aisle(43, 55.45, 46.6, 56);
  aisle(44, 59.1, 46.6, 56);
  aisle(1, 65.85, 28.6, 56);
  aisle(2, 69.95, 43, 56);
  aisle(3, 73.7, 43, 56);
  aisle(4, 77.6, 43, 56);
  aisle(5, 81.65, 28.6, 56);
  aisle(6, 85.7, 28.6, 56);
  aisle(7, 89.85, 28.6, 56);
  aisle(8, 94.15, 28.6, 56);
  aisle(9, 98.4, 28.6, 56);
  aisle(10, 102.75, 28.6, 56);
  aisle(11, 107.15, 28.6, 56);
  aisle(12, 111.45, 28.6, 56);
  aisle(13, 117.45, 28.6, 56);
  aisle(14, 124.35, 28.6, 56);
  aisle(15, 130.55, 28.6, 56);
  aisle(16, 136.15, 28.6, 63);
  aisle(17, 141.2, 28.6, 63);
  aisle(18, 145.7, 28.6, 63);
  aisle(19, 149.1, 28.6, 63);

  // doors + points of interest — created AFTER the areas so the markers (and
  // their labels) sit on top and stay selectable
  elements.push({ type: 'entrance', shape: 'point', geometry: { x: 62.6, y: 66.3 }, label: 'Main Entrance' });
  elements.push({ type: 'exit', shape: 'point', geometry: { x: 18.3, y: 66.3 }, label: 'Garden Center Exit' });
  elements.push({ type: 'exit', shape: 'point', geometry: { x: 111.3, y: 66.3 }, label: 'Exit' });
  elements.push({ type: 'exit', shape: 'point', geometry: { x: 130.1, y: 66.3 }, label: 'Exit' });
  elements.push({ type: 'exit', shape: 'point', geometry: { x: 53.7, y: 0.3 }, label: 'Exit' });
  elements.push({ type: 'exit', shape: 'point', geometry: { x: 79.4, y: 0.3 }, label: 'Exit' });
  elements.push({ type: 'exit', shape: 'point', geometry: { x: 93.7, y: 0.3 }, label: 'Exit' });
  elements.push({ type: 'exit', shape: 'point', geometry: { x: 130.9, y: 0.3 }, label: 'Exit' });
  elements.push({ type: 'exit', shape: 'point', geometry: { x: 154.7, y: 30.4 }, label: 'Exit' });
  // the plan's orange squares (help desks) and its eye-wash stations
  elements.push({ type: 'poi', shape: 'point', geometry: { x: 94.6, y: 21.6 }, label: 'Kitchen Showroom Help Desk' });
  elements.push({ type: 'poi', shape: 'point', geometry: { x: 73.1, y: 35.1 }, label: 'Design Place Desk' });
  elements.push({ type: 'poi', shape: 'point', geometry: { x: 85.4, y: 52 }, label: 'Paint Desk' });
  elements.push({ type: 'poi', shape: 'point', geometry: { x: 137.7, y: 21.1 }, label: 'Millwork Desk' });
  elements.push({ type: 'poi', shape: 'point', geometry: { x: 73.5, y: 62.9 }, label: 'Returns & Service Desk' });
  elements.push({ type: 'poi', shape: 'point', geometry: { x: 126.3, y: 62.9 }, label: 'Pro Desk' });
  elements.push({ type: 'poi', shape: 'point', geometry: { x: 98.9, y: 69.9 }, label: 'Tool Rental Desk' });
  elements.push({ type: 'poi', shape: 'point', geometry: { x: 39.9, y: 16.9 }, label: 'Eye Wash' });
  elements.push({ type: 'poi', shape: 'point', geometry: { x: 115.1, y: 30.4 }, label: 'Eye Wash' });

  /* ---------- shelves: EVERY shelf is one titled group --------------------- */
  // [label, category, centre x, centre y, run length, depth, rotation, face, height]
  // A run is a long rect — its width runs along the shelf and its rotation
  // turns it (a vertical run is rot 90, the way the editor's rotate tool makes
  // one), the frame the app's shelf logic is written in. `face` is the side
  // shoppers stand on (N/S/E/W, or C for the middle of a display): the group's
  // pin goes a quarter-depth in from it.
  const groups: { label: string; cat: string; cx: number; cy: number; len: number; depth: number; rot: number; face: string; height?: number }[] = [];
  const g = (label: string, cat: string, cx: number, cy: number, len: number, depth: number, rot: number = 0, face: string = 'C', height?: number) =>
    groups.push({ label, cat, cx, cy, len, depth, rot, face, height });
  g('Voltage Testers & Multimeters', 'Electrical', 48.775, 13.225, 7.85, 0.65, 90, 'W');
  g('Circuit Testers & Fish Tape', 'Electrical', 48.775, 21.075, 7.85, 0.65, 90, 'W');
  g('Ceiling Fans', 'Electrical', 49.425, 13.225, 7.85, 0.65, 90, 'E');
  g('Smoke & Carbon Monoxide Detectors', 'Electrical', 49.425, 21.075, 7.85, 0.65, 90, 'E');
  g('Ceiling Lights & Chandeliers', 'Lighting', 52.975, 13.225, 7.85, 0.65, 90, 'W');
  g('Pendants & Island Pendants', 'Lighting', 52.975, 21.075, 7.85, 0.65, 90, 'W');
  g('Smart Switches & Dimmers', 'Electrical', 53.625, 13.225, 7.85, 0.65, 90, 'E');
  g('Smart Thermostats & Home Automation', 'Electrical', 53.625, 21.075, 7.85, 0.65, 90, 'E');
  g('Track & Recessed Lighting', 'Lighting', 57.175, 13.225, 7.85, 0.65, 90, 'W');
  g('Wall Sconces & Vanity Lights', 'Lighting', 57.175, 21.075, 7.85, 0.65, 90, 'W');
  g('Under-Cabinet & Puck Lights', 'Lighting', 57.825, 13.225, 7.85, 0.65, 90, 'E');
  g('Strip Lights & Rope Lights', 'Lighting', 57.825, 21.075, 7.85, 0.65, 90, 'E');
  g('Table & Desk Lamps', 'Lighting', 61.375, 13.225, 7.85, 0.65, 90, 'W');
  g('Floor Lamps & Night Lights', 'Lighting', 61.375, 21.075, 7.85, 0.65, 90, 'W');
  g('Flush & Semi-Flush Lights', 'Lighting', 62.025, 13.225, 7.85, 0.65, 90, 'E');
  g('Solar & Dusk-to-Dawn Lights', 'Lighting', 62.025, 21.075, 7.85, 0.65, 90, 'E');
  g('Wall Plates & Junction Boxes', 'Electrical', 65.675, 13.225, 7.85, 0.65, 90, 'W');
  g('Ceiling Fans & Fan Kits', 'Lighting', 65.675, 21.075, 7.85, 0.65, 90, 'W');
  g('Underlayment & Floor Leveler', 'Flooring', 66.325, 13.225, 7.85, 0.65, 90, 'E');
  g('Floor Molding, Transition Strips & Thresholds', 'Flooring', 66.325, 21.075, 7.85, 0.65, 90, 'E');
  g('Storage Bins & Totes', 'Storage & Organization', 69.375, 13.225, 7.85, 0.65, 90, 'W');
  g('Storage Crates & Storage Bags', 'Storage & Organization', 69.375, 21.075, 7.85, 0.65, 90, 'W');
  g('Shelving Units & Garage Storage', 'Storage & Organization', 70.025, 13.225, 7.85, 0.65, 90, 'E');
  g('Storage Cabinets & Storage Drawers', 'Storage & Organization', 70.025, 21.075, 7.85, 0.65, 90, 'E');
  g('Ceramic & Porcelain Tile', 'Flooring', 73.575, 13.225, 7.85, 0.65, 90, 'W');
  g('Natural Stone, Marble & Granite Tile', 'Flooring', 73.575, 21.075, 7.85, 0.65, 90, 'W');
  g('Cork & Bamboo Flooring', 'Flooring', 74.225, 13.225, 7.85, 0.65, 90, 'E');
  g('Carpet & Carpet Tiles', 'Flooring', 74.225, 21.075, 7.85, 0.65, 90, 'E');
  g('Engineered & Solid Hardwood', 'Flooring', 77.975, 13.225, 7.85, 0.65, 90, 'W');
  g('Laminate Flooring', 'Flooring', 77.975, 21.075, 7.85, 0.65, 90, 'W');
  g('Blinds & Shades', 'Doors & Windows', 78.625, 13.225, 7.85, 0.65, 90, 'E');
  g('Curtains, Drapes & Interior Shutters', 'Doors & Windows', 78.625, 21.075, 7.85, 0.65, 90, 'E');
  g('Kitchen Faucets & Bathroom Faucets', 'Kitchens & Bath', 82.525, 13.225, 7.85, 0.65, 90, 'E');
  g('Shower Faucets & Showerheads', 'Kitchens & Bath', 82.525, 21.075, 7.85, 0.65, 90, 'E');
  g('Kitchen Sinks & Bathroom Sinks', 'Kitchens & Bath', 88, 13, 4.8, 2.6, 0, 'C', 1.1);
  g('Storage Cabinets & Closet Systems', 'Kitchens & Bath', 98, 13, 4.8, 2.6, 0, 'C', 1.1);
  g('Water Filters & Garbage Disposals', 'Kitchens & Bath', 88, 21, 4, 2.6, 0, 'C', 1.1);
  g('Shelving Units & Pantry Organizers', 'Kitchens & Bath', 98, 21, 4.6, 2.6, 0, 'C', 1.1);
  g('String Lights & Motion Sensor Lights', 'Lighting', 60.8, 1.25, 9.6, 1.6, 0, 'S', 2.2);
  g('Under-Bed Storage & Storage Ottomans', 'Storage & Organization', 86.7, 1.25, 11, 1.6, 0, 'S', 2.2);
  g('Storage Benches & Over-the-Door Organizers', 'Storage & Organization', 99.45, 1.25, 8.5, 1.6, 0, 'S', 2.2);
  g('Handheld Showers', 'Kitchens & Bath', 103.875, 9.025, 10.65, 0.65, 90, 'W');
  g('Cabinet Organizers & Drawer Organizers', 'Kitchens & Bath', 103.875, 19.675, 10.65, 0.65, 90, 'W');
  g('Storage Baskets, Bins & Totes', 'Kitchens & Bath', 104.525, 9.025, 10.65, 0.65, 90, 'E');
  g('Storage Drawers & Under-Bed Storage', 'Kitchens & Bath', 104.525, 19.675, 10.65, 0.65, 90, 'E');
  g('Closet Organizers & Shoe Racks', 'Kitchens & Bath', 106.975, 9.025, 10.65, 0.65, 90, 'W');
  g('Shoe Organizers & Wall Hooks', 'Kitchens & Bath', 106.975, 19.675, 10.65, 0.65, 90, 'W');
  g('Laundry Hampers & Laundry Baskets', 'Kitchens & Bath', 107.625, 9.025, 10.65, 0.65, 90, 'E');
  g('Trash Cans & Recycling Bins', 'Kitchens & Bath', 107.625, 19.675, 10.65, 0.65, 90, 'E');
  g('Trash Cans & Storage Totes', 'Storage & Organization', 110.075, 9.025, 10.65, 0.65, 90, 'W');
  g('Tool Boxes & Tool Chests', 'Storage & Organization', 110.725, 9.025, 10.65, 0.65, 90, 'E');
  g('Tool Cabinets & Workbenches', 'Storage & Organization', 110.725, 19.675, 10.65, 0.65, 90, 'E');
  g('Closet Organizers & Closet Systems', 'Storage & Organization', 113.175, 9.025, 10.65, 0.65, 90, 'W');
  g('Cabinet Organizers & Wall Hooks', 'Storage & Organization', 113.175, 19.675, 10.65, 0.65, 90, 'W');
  g('Drawer Organizers & Shoe Organizers', 'Storage & Organization', 113.825, 9.025, 10.65, 0.65, 90, 'E');
  g('Pantry Organizers & Shoe Racks', 'Storage & Organization', 113.825, 19.675, 10.65, 0.65, 90, 'E');
  g('Lockers & Safety Cabinets', 'Storage & Organization', 116.375, 9.025, 10.65, 0.65, 90, 'W');
  g('Laundry Hampers & Storage Baskets', 'Storage & Organization', 116.375, 19.675, 10.65, 0.65, 90, 'W');
  g('Studs & Joists', 'Lumber', 117.025, 9.025, 10.65, 0.65, 90, 'E');
  g('Timbers, Beams & Posts', 'Lumber', 117.025, 19.675, 10.65, 0.65, 90, 'E');
  g('Plywood & OSB Panels', 'Lumber', 122.5, 9.025, 10.65, 1, 90, 'W', 2.4);
  g('MDF Board & Particle Board', 'Lumber', 122.5, 19.675, 10.65, 1, 90, 'W', 2.4);
  g('Crown Molding & Chair Rail', 'Lumber', 123.5, 9.025, 10.65, 1, 90, 'E', 2.4);
  g('Baseboards & Casing', 'Lumber', 123.5, 19.675, 10.65, 1, 90, 'E', 2.4);
  g('Lumber & Boards', 'Lumber', 128.975, 7.15, 6.9, 0.65, 90, 'W');
  g('Planks & Slats', 'Lumber', 128.975, 14.05, 6.9, 0.65, 90, 'W');
  g('Interior Doors & Closet Doors', 'Doors & Windows', 129.625, 10.6, 13.8, 0.65, 90, 'E');
  g('Bifold Doors & Barn Doors', 'Doors & Windows', 139.975, 7.15, 6.9, 0.65, 90, 'W');
  g('Storm Doors & Security Doors', 'Doors & Windows', 139.975, 14.05, 6.9, 0.65, 90, 'W');
  g('Window Film & Window Screens', 'Doors & Windows', 140.625, 10.6, 13.8, 0.65, 90, 'E');
  g('Window Frames & Window Trim', 'Doors & Windows', 150.6, 10.6, 13.8, 1.3, 90, 'W');
  g('Trim & Molding', 'Lumber', 143.7, 24.3, 5.8, 1.2, 0, 'N');
  g('Extension Cords & Power Strips', 'Electrical', 46.075, 31.875, 6.55, 0.65, 90, 'W');
  g('Power Cords & Surge Protectors', 'Electrical', 46.075, 38.425, 6.55, 0.65, 90, 'W');
  g('Electrical Wire & Romex Cable', 'Electrical', 46.725, 31.875, 6.55, 0.65, 90, 'E');
  g('THHN Wire & Conduit', 'Electrical', 46.725, 38.425, 6.55, 0.65, 90, 'E');
  g('Outlets & Receptacles', 'Electrical', 49.675, 31.875, 6.55, 0.65, 90, 'W');
  g('GFCI Outlets & Light Switches', 'Electrical', 49.675, 38.425, 6.55, 0.65, 90, 'W');
  g('Circuit Breakers & Load Centers', 'Electrical', 50.325, 31.875, 6.55, 0.65, 90, 'E');
  g('Junction & Outlet Boxes', 'Electrical', 50.325, 38.425, 6.55, 0.65, 90, 'E');
  g('Landscape & Path Lights', 'Lighting', 53.275, 31.875, 6.55, 0.65, 90, 'W');
  g('Flood & Security Lights', 'Lighting', 53.275, 38.425, 6.55, 0.65, 90, 'W');
  g('Bathroom Exhaust Fans', 'Lighting', 53.925, 31.875, 6.55, 0.65, 90, 'E');
  g('Wire Connectors & Cable Staples', 'Electrical', 56.975, 31.875, 6.55, 0.65, 90, 'W');
  g('Transfer Switches & Grounding Rods', 'Electrical', 56.975, 38.425, 6.55, 0.65, 90, 'W');
  g('First Aid & Fire Safety', 'Safety & Workwear', 57.625, 31.875, 6.55, 0.65, 90, 'E');
  g('Safety Glasses & Work Gloves', 'Safety & Workwear', 60.575, 31.875, 6.55, 0.65, 90, 'W');
  g('Hard Hats & Safety Vests', 'Safety & Workwear', 60.575, 38.425, 6.55, 0.65, 90, 'W');
  g('Respirators & Dust Masks', 'Safety & Workwear', 61.225, 31.875, 6.55, 0.65, 90, 'E');
  g('Work Boots & Steel-Toe Boots', 'Safety & Workwear', 61.225, 38.425, 6.55, 0.65, 90, 'E');
  g('Riding & Zero-Turn Mowers', 'Lawn & Garden', 46.075, 51.3, 9.4, 0.65, 90, 'W');
  g('Push & Self-Propelled Mowers', 'Lawn & Garden', 46.725, 51.3, 9.4, 0.65, 90, 'E');
  g('Fertilizer & Plant Food', 'Lawn & Garden', 49.675, 51.3, 9.4, 0.65, 90, 'W');
  g('Grass Seed & Sod', 'Lawn & Garden', 50.325, 51.3, 9.4, 0.65, 90, 'E');
  g('Weed Killer & Crabgrass Preventer', 'Lawn & Garden', 53.275, 51.3, 9.4, 0.65, 90, 'W');
  g('Insect Killer & Grub Control', 'Lawn & Garden', 53.925, 51.3, 9.4, 0.65, 90, 'E');
  g('Fungicide, Herbicide & Moss Control', 'Lawn & Garden', 56.975, 51.3, 9.4, 0.65, 90, 'W');
  g('Lime & Soil Test Kits', 'Lawn & Garden', 57.625, 51.3, 9.4, 0.65, 90, 'E');
  g('Mulch & Compost', 'Lawn & Garden', 60.575, 51.3, 9.4, 0.65, 90, 'W');
  g('Pine Straw & Landscape Fabric', 'Lawn & Garden', 61.225, 51.3, 9.4, 0.65, 90, 'E');
  g('Light Bulbs', 'Lighting', 63.925, 33.15, 9.1, 0.65, 90, 'E');
  g('Luxury Vinyl Planks & Vinyl Planks', 'Flooring', 71.4, 32.5, 4.4, 2.6, 0, 'C', 1.1);
  g('Marble Tile & Granite Tile', 'Flooring', 76, 32.5, 4.4, 2.6, 0, 'C', 1.1);
  g('Carpet & Runners', 'Flooring', 67.775, 46.25, 6.5, 0.65, 90, 'W');
  g('Luxury Vinyl Tile', 'Flooring', 68.425, 46.25, 6.5, 0.65, 90, 'E');
  g('Area Rugs & Runners', 'Flooring', 68.425, 52.75, 6.5, 0.65, 90, 'E');
  g('Grout, Thinset & Mortar', 'Flooring', 71.475, 46.25, 6.5, 0.65, 90, 'W');
  g('Floor Patch & Floor Leveler', 'Flooring', 71.475, 52.75, 6.5, 0.65, 90, 'W');
  g('Floor Primer & Floor Sealer', 'Flooring', 72.125, 46.25, 6.5, 0.65, 90, 'E');
  g('Floor Refinisher & Floor Nailer', 'Flooring', 72.125, 52.75, 6.5, 0.65, 90, 'E');
  g('Carpet Tiles & Area Rugs', 'Flooring', 75.275, 46.25, 6.5, 0.65, 90, 'W');
  g('Vinyl Flooring & Vinyl Sheets', 'Flooring', 75.275, 52.75, 6.5, 0.65, 90, 'W');
  g('Paint Remover & Paint Additives', 'Paint', 75.925, 46.25, 6.5, 0.65, 90, 'E');
  g('Interior Paint & Exterior Paint', 'Paint', 75.925, 52.75, 6.5, 0.65, 90, 'E');
  g('Packaging Tape & Shipping Tape', 'Paint', 79.275, 46.25, 6.5, 0.65, 90, 'W');
  g('Foam Tape & Mounting Tape', 'Paint', 79.275, 52.75, 6.5, 0.65, 90, 'W');
  g('Interior Paint & Primer', 'Paint', 79.925, 33.15, 9.1, 0.65, 90, 'E');
  g('Exterior Paint & Spray Paint', 'Paint', 79.925, 42.25, 9.1, 0.65, 90, 'E');
  g('Stain, Wood Stain & Deck Stain', 'Paint', 79.925, 51.4, 9.2, 0.65, 90, 'E');
  g('Concrete Stain, Sealer & Waterproofer', 'Paint', 83.375, 33.15, 9.1, 0.65, 90, 'W');
  g('Caulk & Acrylic Caulk', 'Paint', 83.375, 42.25, 9.1, 0.65, 90, 'W');
  g('Wood Filler, Patching Compound & Spackle', 'Paint', 83.375, 51.4, 9.2, 0.65, 90, 'W');
  g('Paint Brushes & Paint Rollers', 'Paint', 84.025, 32.215, 7.23, 0.65, 90, 'E');
  g('Paint Trays, Roller Covers & Drop Cloths', 'Paint', 84.025, 39.45, 7.24, 0.65, 90, 'E');
  g('Duct Tape & Electrical Tape', 'Paint', 84.025, 46.685, 7.23, 0.65, 90, 'E');
  g('Paint Thinner & Mineral Spirits', 'Paint', 87.375, 32.215, 7.23, 0.65, 90, 'W');
  g('Paint Sprayers, Texture & Glaze', 'Paint', 87.375, 39.45, 7.24, 0.65, 90, 'W');
  g('Super Glue & Epoxy', 'Paint', 87.375, 46.685, 7.23, 0.65, 90, 'W');
  g('Wood Glue & Construction Adhesive', 'Paint', 88.025, 33.15, 9.1, 0.65, 90, 'E');
  g('Spray Adhesive & Contact Cement', 'Paint', 88.025, 42.25, 9.1, 0.65, 90, 'E');
  g('Silicone Sealant & RTV Silicone', 'Paint', 88.025, 51.4, 9.2, 0.65, 90, 'E');
  g('Polyurethane & Hybrid Polymer Sealant', 'Paint', 91.675, 33.15, 9.1, 0.65, 90, 'W');
  g('Tile Adhesive & Flooring Adhesive', 'Paint', 91.675, 42.25, 9.1, 0.65, 90, 'W');
  g('Painter’s Tape & Masking Tape', 'Paint', 91.675, 51.4, 9.2, 0.65, 90, 'W');
  g('Pipes & Pipe Fittings', 'Plumbing', 92.325, 33.15, 9.1, 0.65, 90, 'E');
  g('Elbows, Tees & Couplings', 'Plumbing', 92.325, 42.25, 9.1, 0.65, 90, 'E');
  g('Valves & Shut-Off Valves', 'Plumbing', 92.325, 51.4, 9.2, 0.65, 90, 'E');
  g('Drains & P-Traps', 'Plumbing', 95.975, 33.15, 9.1, 0.65, 90, 'W');
  g('Water Heaters', 'Plumbing', 95.975, 42.25, 9.1, 0.65, 90, 'W');
  g('Tankless Water Heaters', 'Plumbing', 95.975, 51.4, 9.2, 0.65, 90, 'W');
  g('Toilets & Toilet Seats', 'Plumbing', 96.625, 33.15, 9.1, 0.65, 90, 'E');
  g('Fill Valves & Wax Rings', 'Plumbing', 96.625, 42.25, 9.1, 0.65, 90, 'E');
  g('Flush Valves & Flappers', 'Plumbing', 96.625, 51.4, 9.2, 0.65, 90, 'E');
  g('Ball Valves & Gate Valves', 'Plumbing', 100.175, 33.167, 9.133, 0.65, 90, 'W');
  g('Adapters & Nipples', 'Plumbing', 100.175, 42.3, 9.133, 0.65, 90, 'W');
  g('Unions & Flanges', 'Plumbing', 100.175, 51.433, 9.133, 0.65, 90, 'W');
  g('Water Softeners & Water Filters', 'Plumbing', 100.825, 37.7, 18.2, 0.65, 90, 'E');
  g('Garbage Disposals & Sink Drains', 'Plumbing', 100.825, 51.4, 9.2, 0.65, 90, 'E');
  g('Sump Pumps & Sewage Pumps', 'Plumbing', 104.675, 37.7, 18.2, 0.65, 90, 'W');
  g('Supply Lines & Shut-Off Valves', 'Plumbing', 104.675, 51.4, 9.2, 0.65, 90, 'W');
  g('Wood Screws & Deck Screws', 'Hardware', 105.325, 33.15, 9.1, 0.65, 90, 'E');
  g('Drywall & Sheet Metal Screws', 'Hardware', 105.325, 42.25, 9.1, 0.65, 90, 'E');
  g('Lag Screws & Machine Screws', 'Hardware', 105.325, 51.4, 9.2, 0.65, 90, 'E');
  g('Nails & Concrete Anchors', 'Hardware', 108.975, 33.15, 9.1, 0.65, 90, 'W');
  g('Nuts, Washers & Bolts', 'Hardware', 108.975, 42.25, 9.1, 0.65, 90, 'W');
  g('Rivets, Pins & Threaded Rods', 'Hardware', 108.975, 51.4, 9.2, 0.65, 90, 'W');
  g('Door Knobs, Door Levers & Deadbolts', 'Hardware', 109.625, 33.15, 9.1, 0.65, 90, 'E');
  g('Cabinet Knobs, Pulls & Drawer Slides', 'Hardware', 109.625, 42.25, 9.1, 0.65, 90, 'E');
  g('House Numbers, Hooks & Door Knockers', 'Hardware', 109.625, 51.4, 9.2, 0.65, 90, 'E');
  g('Screwdrivers & Plier Sets', 'Hand Tools', 113.275, 33.15, 9.1, 0.65, 90, 'W');
  g('Hammers, Wrenches & Sockets', 'Hand Tools', 113.275, 42.25, 9.1, 0.65, 90, 'W');
  g('Tape Measures & Levels', 'Hand Tools', 113.275, 51.4, 9.2, 0.65, 90, 'W');
  g('Cordless Drills & Impact Drivers', 'Power Tools', 113.925, 33.15, 9.1, 0.65, 90, 'E');
  g('Circular Saws, Miter Saws & Jigsaws', 'Power Tools', 113.925, 42.25, 9.1, 0.65, 90, 'E');
  g('Grinders, Sanders & Routers', 'Power Tools', 113.925, 51.4, 9.2, 0.65, 90, 'E');
  g('Chisels, Saws & Utility Knives', 'Hand Tools', 120.975, 33.15, 9.1, 0.65, 90, 'W');
  g('Clamps, Vises & Bench Tools', 'Hand Tools', 120.975, 42.25, 9.1, 0.65, 90, 'W');
  g('Nailers, Oscillating Tools & Heat Guns', 'Power Tools', 120.975, 51.4, 9.2, 0.65, 90, 'W');
  g('Deck Boards & Fence Pickets', 'Lumber', 121.625, 33.15, 9.1, 0.65, 90, 'E');
  g('Fence Posts & Fence Rails', 'Lumber', 121.625, 42.25, 9.1, 0.65, 90, 'E');
  g('Landscape Timbers & Railroad Ties', 'Lumber', 121.625, 51.4, 9.2, 0.65, 90, 'E');
  g('Hardboard & Paneling', 'Lumber', 126.9, 33.15, 9.1, 1, 90, 'W', 2.4);
  g('Shiplap & Tongue & Groove', 'Lumber', 126.9, 42.25, 9.1, 1, 90, 'W', 2.4);
  g('Furring Strips, Lath & Battens', 'Lumber', 126.9, 51.4, 9.2, 1, 90, 'W', 2.4);
  g('Wainscoting & Wall Planks', 'Lumber', 127.9, 33.15, 9.1, 1, 90, 'E', 2.4);
  g('2x4 & 2x6 Dimensional Lumber', 'Lumber', 127.9, 42.25, 9.1, 1, 90, 'E', 2.4);
  g('2x10, 2x12 & 4x4 Timbers', 'Lumber', 127.9, 51.4, 9.2, 1, 90, 'E', 2.4);
  g('1x4, 1x6 & 1x12 Boards', 'Lumber', 133.375, 34.335, 11.47, 0.65, 90, 'W');
  g('4x4, 4x6 & 6x6 Posts', 'Lumber', 133.375, 45.8, 11.46, 0.65, 90, 'W');
  g('Dowels & Dimensional Boards', 'Lumber', 133.375, 57.265, 11.47, 0.65, 90, 'W');
  g('Patio Doors & Sliding Patio Doors', 'Doors & Windows', 134.025, 34.335, 11.47, 0.65, 90, 'E');
  g('French Doors & Entry Doors', 'Doors & Windows', 134.025, 45.8, 11.46, 0.65, 90, 'E');
  g('Front Doors & Exterior Doors', 'Doors & Windows', 134.025, 57.265, 11.47, 0.65, 90, 'E');
  g('Door Frames & Thresholds', 'Doors & Windows', 138.275, 34.335, 11.47, 0.65, 90, 'W');
  g('Screen Doors & Door Hardware', 'Doors & Windows', 138.275, 45.8, 11.46, 0.65, 90, 'W');
  g('Interior Trim & Door Casing', 'Doors & Windows', 138.275, 57.265, 11.47, 0.65, 90, 'W');
  g('Double-Hung & Single-Hung Windows', 'Doors & Windows', 138.925, 34.335, 11.47, 0.65, 90, 'E');
  g('Casement, Awning & Sliding Windows', 'Doors & Windows', 138.925, 45.8, 11.46, 0.65, 90, 'E');
  g('Picture, Garden & Bay Windows', 'Doors & Windows', 138.925, 57.265, 11.47, 0.65, 90, 'E');
  g('Replacement & New Construction Windows', 'Doors & Windows', 143.475, 34.335, 11.47, 0.65, 90, 'W');
  g('Skylights & Glass Block Windows', 'Doors & Windows', 143.475, 45.8, 11.46, 0.65, 90, 'W');
  g('Hurricane Shutters & Exterior Shutters', 'Doors & Windows', 143.475, 57.265, 11.47, 0.65, 90, 'W');
  g('Concrete Mix & Cement', 'Concrete', 144.125, 34.335, 11.47, 0.65, 90, 'E');
  g('Mortar, Stucco & Grout', 'Concrete', 144.125, 45.8, 11.46, 0.65, 90, 'E');
  g('Concrete Patch & Asphalt Patch', 'Concrete', 144.125, 57.265, 11.47, 0.65, 90, 'E');
  g('Concrete Stain, Concrete Dye & Concrete Paint', 'Concrete', 147.275, 34.335, 11.47, 0.65, 90, 'W');
  g('Concrete Sealer & Driveway Sealer', 'Concrete', 147.275, 45.8, 11.46, 0.65, 90, 'W');
  g('Epoxy Coating & Garage Floor Coating', 'Concrete', 147.275, 57.265, 11.47, 0.65, 90, 'W');
  g('Roof Shingles & Architectural Shingles', 'Roofing', 147.925, 34.335, 11.47, 0.65, 90, 'E');
  g('Roof Coating & Roof Sealant', 'Roofing', 147.925, 45.8, 11.46, 0.65, 90, 'E');
  g('Gutters & Downspouts', 'Roofing', 147.925, 57.265, 11.47, 0.65, 90, 'E');
  g('Metal Roofing & Corrugated Panels', 'Roofing', 150.6, 34.335, 11.47, 1.3, 90, 'W', 2);
  g('Roof Insulation & Radiant Barrier', 'Roofing', 150.6, 45.8, 11.46, 1.3, 90, 'W', 2);
  g('Roof Vents, Roof Flashing & Drip Edge', 'Roofing', 150.6, 57.265, 11.47, 1.3, 90, 'W', 2);
  g('Refrigerators', 'Appliances', 80.65, 64.5, 1.5, 1.6, 0, 'N', 2);
  g('Ice Makers', 'Appliances', 82.15, 64.5, 1.5, 1.6, 0, 'N', 2);
  g('Ranges & Ovens', 'Appliances', 83.65, 64.5, 1.5, 1.6, 0, 'N', 2);
  g('Microwaves', 'Appliances', 85.15, 64.5, 1.5, 1.6, 0, 'N', 2);
  g('Dishwashers', 'Appliances', 86.65, 64.5, 1.5, 1.6, 0, 'N', 2);
  g('Washers & Dryers', 'Appliances', 88.15, 64.5, 1.5, 1.6, 0, 'N', 2);
  g('Air Conditioners', 'Appliances', 89.65, 64.5, 1.5, 1.6, 0, 'N', 2);
  g('Vacuums', 'Appliances', 91.15, 64.5, 1.5, 1.6, 0, 'N', 2);
  g('Table Saws & Combo Kits', 'Power Tools', 85.5, 72.3, 17, 1.3, 0, 'N', 2);
  g('Gas & Pellet Grills', 'Grills & Outdoor', 13.5, 30.675, 15, 0.65, 0, 'N');
  g('Charcoal Grills & Smokers', 'Grills & Outdoor', 28.5, 30.675, 15, 0.65, 0, 'N');
  g('Grill Tools & Grill Covers', 'Grills & Outdoor', 13.5, 31.325, 15, 0.65, 0, 'S');
  g('Charcoal, Wood Chips & Smoking Wood', 'Grills & Outdoor', 28.5, 31.325, 15, 0.65, 0, 'S');
  g('Patio Furniture Sets', 'Grills & Outdoor', 13.5, 40.675, 15, 0.65, 0, 'N');
  g('Patio Umbrellas & Shade Sails', 'Grills & Outdoor', 28.5, 40.675, 15, 0.65, 0, 'N');
  g('Outdoor Rugs & Patio Cushions', 'Grills & Outdoor', 13.5, 41.325, 15, 0.65, 0, 'S');
  g('Fire Pits, Patio Heaters & Outdoor Fireplaces', 'Grills & Outdoor', 28.5, 41.325, 15, 0.65, 0, 'S');
  g('Christmas Trees & Christmas Lights', 'Seasonal', 13.5, 50.675, 15, 0.65, 0, 'N');
  g('Holiday Ornaments & Wreaths', 'Seasonal', 28.5, 50.675, 15, 0.65, 0, 'N');
  g('Garden Hoses & Hose Reels', 'Lawn & Garden', 13.5, 51.325, 15, 0.65, 0, 'S');
  g('Paver Base & Topsoil', 'Lawn & Garden', 28.5, 51.325, 15, 0.65, 0, 'S');
  g('Garden Soil & Potting Soil', 'Lawn & Garden', 1.35, 29.5, 13, 1.8, 90, 'E', 1.8);
  g('Topsoil & Peat Moss', 'Lawn & Garden', 1.35, 42.5, 13, 1.8, 90, 'E', 1.8);
  g('Holiday Inflatables & Yard Decorations', 'Seasonal', 1.35, 55.5, 13, 1.8, 90, 'E', 1.8);
  g('Coolers, Deck Boxes & Firewood Racks', 'Grills & Outdoor', 9.3, 21.95, 12.6, 1.8, 0, 'S', 1.8);
  g('Bug Zappers & Mosquito Traps', 'Grills & Outdoor', 21.9, 21.95, 12.6, 1.8, 0, 'S', 1.8);
  g('Pizza Ovens & Outdoor Kitchens', 'Grills & Outdoor', 34.5, 21.95, 12.6, 1.8, 0, 'S', 1.8);

  for (const gr of groups) {
    elements.push({
      type: 'shelf',
      shape: 'rect',
      geometry: { x: +(gr.cx - gr.len / 2).toFixed(3), y: +(gr.cy - gr.depth / 2).toFixed(3), w: gr.len, h: gr.depth, rot: gr.rot },
      label: gr.label,
      color: HD_COLORS[gr.cat], // the department's colour: shelves, area and chip agree
      meta: JSON.stringify({
        department: gr.cat,
        planWidth: Math.round(Math.min(6, Math.max(1, gr.len)) * 10) / 10,
        ...(gr.height ? { height: gr.height } : {}),
      }),
    });
  }

  /* ---------- catalogue: the departments' own items, with photos ----------- */
  // each item comes in its pack sizes, which share its photo — enough items
  // that every group can hold one of its own
  const products: { name: string; category: string; brand: string; image?: string }[] = [];
  for (const c of HD_CATS) {
    for (const base of c.items) {
      for (const v of HD_VARIANTS) {
        products.push({ name: base + v, category: c.name, brand: BRANDS[products.length % BRANDS.length], image: PHOTOS[base] ?? '' });
      }
    }
  }

  /* ---------- stock: every item faces on the shelf that names it ----------- */
  // A shopper searching any item must land in a group — an item with no facing
  // lists as "out of stock" in the viewer. An item goes to the shelf of its
  // department whose title shares the most words with its name ("Cordless
  // Drill Kit" → "Cordless Drills & Impact Drivers"); one whose name points at
  // no title goes to the emptiest shelf of its department. Each group's first
  // item carries its ONE map pin, the rest are planogram-only facings spread
  // along the shelf and staggered across the levels.
  const words = (text: string) => text.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2).map((w) => w.replace(/s$/, ''));
  const titles = groups.map((gr) => new Set(words(gr.label)));
  const load: number[] = groups.map(() => 0);
  const shelfFor = (item: { name: string; category: string }): number => {
    let best = -1;
    let bestScore = 0;
    groups.forEach((gr, i) => {
      if (gr.cat !== item.category) return;
      const score = words(item.name).filter((w) => titles[i].has(w)).length;
      if (score > bestScore || (score > 0 && score === bestScore && load[i] < load[best])) [best, bestScore] = [i, score];
    });
    if (best < 0) groups.forEach((gr, i) => { if (gr.cat === item.category && (best < 0 || load[i] < load[best])) best = i; });
    load[best] += 1;
    return best;
  };
  const mine: number[][] = groups.map(() => []);
  products.forEach((p, i) => mine[shelfFor(p)].push(i));
  // a group no item chose takes one off the fullest shelf of its department: a
  // group without an item of its own would share a pin's item with another
  groups.forEach((gr, i) => {
    if (mine[i].length) return;
    const donor = mine.reduce((best, items, j) => (j !== i && groups[j].cat === gr.cat && items.length > 1 && (best < 0 || items.length > mine[best].length) ? j : best), -1);
    const item = donor >= 0 ? mine[donor].pop() : undefined;
    if (item != null) mine[i].push(item);
  });
  const locations: Spec['locations'] = [];
  /** A point on a run: `along` (0..1) of its length, `across` (0..1) of its depth, in the rect's own frame. */
  const onRun = (gr: { cx: number; cy: number; len: number; depth: number; rot: number }, along: number, across: number) => {
    const a = (gr.rot * Math.PI) / 180;
    const dx = (along - 0.5) * gr.len;
    const dy = (across - 0.5) * gr.depth;
    return {
      x: +(gr.cx + dx * Math.cos(a) - dy * Math.sin(a)).toFixed(3),
      y: +(gr.cy + dx * Math.sin(a) + dy * Math.cos(a)).toFixed(3),
    };
  };
  const FACE: Record<string, [number, number]> = { N: [0, -1], S: [0, 1], E: [1, 0], W: [-1, 0] };
  /** Where a run's group pin sits across its depth: a quarter-depth in from the
   *  face shoppers stand on (a pin in the middle of a run is as near one long
   *  edge as the other and would anchor on an arbitrary one); a display's in the middle. */
  const across = (gr: { face: string; rot: number }) => {
    if (gr.face === 'C') return 0.5;
    const a = (gr.rot * Math.PI) / 180;
    const [wx, wy] = FACE[gr.face];
    return Math.sin(a) * wx - Math.cos(a) * wy > 0 ? 0.25 : 0.75;
  };
  groups.forEach((gr, gi) => {
    const pinSpan = Math.round(Math.min(6, Math.max(2, gr.len)) * 10) / 10;
    const at = across(gr);
    const items = mine[gi];
    locations.push({ product: items[0], ...onRun(gr, 0.5, at), level: 2, w: 1, pinW: pinSpan, pinH: 0.3, groupPin: 1 });
    const n = Math.max(1, items.length - 1);
    items.slice(1).forEach((p, j) => {
      locations.push({ product: p, ...onRun(gr, (j + 0.5) / n, at), level: (j % 3) + 1, w: 1, pinW: 0.3, groupOnly: 1 });
    });
  });

  return {
    slug: 'home-depot-example', name: 'Home Depot Example', address: '1 Warehouse Row',
    description:
      'Hardware-store example traced from a store directory plan: every department in its own colour and every shelf one titled group — the map shows ONE pin per group, the items live only inside its planogram. The aisles are numbered as the plan numbers them, the Garden Center is a wing of its own, and the help desks, the Tool Rental and the checkouts are where the plan puts them.',
    hours: '6am–10pm daily', floorName: 'Main floor', w: HD_W, h: HD_H,
    elements, categories: HD_CATS, products, locations, skuPrefix: 'HDX', skuPad: 5, layoutVersion: 4,
  };
}

/* ═══════════════════════════════════════════════════════════════════════════
   Convenience Store Example — parity with backend/scripts/demo-specs.mjs
   cornerStoreSpec(): the same floor plan, catalogue and group stocking, expressed
   for D1. Written by a generator; edit the layout, not this.
   ═══════════════════════════════════════════════════════════════════════════ */

const CS_W = 15.9;
const CS_H = 13.2;

/** The areas that hold no products. */
const CS_RESTROOM = '#2d809d'; // teal
const CS_COUNTER = '#9aa0a6'; // grey counters and fixtures

/** Words a shelf's title does not say but its shelf holds (department → title → words), for titles too terse to match by. */
const CS_HINTS: Record<string, Record<string, string[]>> = {
    'Soft Drinks': {
      'Cola, Root Beer & Soda': ['ginger', 'ale', 'citrus'],
      'Water, Juice & Sports Drinks': ['tea', 'energy', 'coconut', 'tonic'],
    },
    'Beer & Cider': {
      'Ale, Cider & Hard Seltzer': ['ipa', 'stout', 'radler', 'seltzer', 'wine', 'hard', 'lemonade'],
    },
    'Milk & Dairy': {
      'Milk, Yogurt & Cheese': ['eggs', 'butter', 'half', 'cream'],
    },
    'Deli': {
      'Deli Sandwiches': ['sandwich', 'wrap', 'panini', 'sub', 'hoagie', 'ciabatta', 'flatbread', 'croissant', 'toastie', 'slices', 'salad', 'hummus', 'deli', 'cheese', 'club', 'italian'],
    },
    'Fresh Produce': {
      'Apples, Oranges & Bananas': ['berries', 'strawberries', 'blueberries', 'raspberries', 'blackberries', 'grapes', 'lemons', 'limes', 'clementines', 'tangerines', 'oranges', 'peaches', 'nectarines', 'pears', 'mangoes', 'pineapples', 'kiwis'],
    },
    'Fountain & Frozen Drinks': {
      'Fountain Drinks': ['fountain'],
      'Fountain Sodas & Frozen Drinks': ['frozen', 'soda', 'lemonade'],
      'Slushies & Frozen Drinks': ['slushie', 'italian'],
    },
    'Salty Snacks': {
      'Potato Chips': ['crisps'],
      'Tortilla Chips & Pretzels': ['popcorn', 'nuts', 'jerky', 'meat', 'sticks', 'crackers', 'puffs', 'rinds', 'nachos'],
    },
    'Candy & Chocolate': {
      'Chocolate & Candy Bars': ['wafer', 'nougat'],
      'Gummy Candy & Peanut Butter Cups': ['sour', 'worms', 'bears'],
      'Hard Candy & Licorice': ['jelly', 'beans'],
      'Chewy Candy & Sour Candy': ['chews'],
    },
    'Bakery': {
      'Cookies & Muffins': ['rolls', 'turnovers'],
      'Donuts & Snack Cakes': ['jaffa', 'madeleines'],
    },
    'Coffee & Tea': {
      'Coffee & Tea': ['chai', 'chocolate', 'creamer', 'latte'],
      'K-Cup Pods & Instant Coffee': ['pods'],
    },
    'Hot Food': {
      'Hot Dogs': ['burgers', 'sandwiches', 'cheese', 'wraps', 'paninis', 'pork', 'chili'],
      'Hot Dogs & Corn Dogs': ['sausage', 'pretzels', 'sticks', 'poppers', 'rolls', 'empanadas', 'dumplings', 'meatballs'],
      'Hot Dogs & Taquitos': ['tacos', 'burritos', 'fries', 'onion', 'potatoes', 'wedges'],
      'Nachos & Quesadillas': ['pizza', 'wings', 'cheese', 'biscuits', 'bread', 'breadsticks', 'cinnamon', 'donuts', 'muffins', 'bagels', 'croissants', 'cookies', 'brownies', 'samosa', 'pie'],
    },
    'Pantry Essentials': {
      'Cereal & Breakfast Bars': ['oatmeal', 'granola', 'pastries', 'flakes'],
      'Bread & Buns': ['muffins', 'tortillas', 'flatbread', 'bagels', 'pita', 'sourdough', 'loaf'],
      'Canned Soup, Beans & Vegetables': ['chili', 'tuna', 'chicken', 'broth', 'chickpeas', 'tomatoes'],
      'Pasta, Rice & Peanut Butter': ['noodles', 'sauce', 'cheese', 'sugar', 'flour'],
    },
    'Household': {
      'Batteries, Lighters & Chargers': ['charging', 'cable', 'bank', 'lighter'],
      'Paper Towels & Trash Bags': ['tissue', 'soap', 'detergent', 'cleaners', 'wipes', 'sponges', 'kitchen', 'roll', 'bin', 'plates', 'storage', 'pads', 'fresh'],
    },
    'Auto Care': {
      'Car Wash & Tire Shine': ['wax', 'cleaner', 'polish', 'detailer', 'ceramic', 'coating', 'degreaser', 'restorer', 'remover', 'jump', 'starter', 'inflator', 'scraper'],
    },
    'Health & Beauty': {
      'First Aid & Pain Relief': ['antacid'],
      'Vitamins & Cold Medicine': ['allergy', 'cough', 'multivitamin'],
      'Soap, Deodorant & Toothpaste': ['wash', 'shampoo', 'lotion', 'gel'],
    },
    'Seasonal': {
      'Wreaths & Holiday Décor': ['ornaments', 'garlands', 'stockings', 'inflatables', 'decorations', 'figurines', 'flameless', 'lanterns', 'trees', 'lights', 'nutcrackers', 'calendars', 'advent', 'wreath', 'pumpkin'],
      'Balloons & Party Supplies': ['holiday', 'hats', 'favors', 'tablecloths', 'covers', 'napkins', 'treat', 'goodie', 'piñatas', 'streamers', 'confetti', 'toppers', 'blowers', 'noisemakers', 'bubbles', 'glow', 'booth', 'backdrops', 'candles', 'sparklers', 'decoration'],
      'Gift Wrap & Greeting Cards': ['holiday', 'wrapping', 'paper', 'tissue', 'boxes', 'bows', 'ribbon', 'cards', 'invitations', 'gift'],
    },
    'Magazines & Newspapers': {
      'Celebrity & Entertainment Magazines': ['novel', 'weekly', 'health'],
      'Food & Home Magazines': ['cookbook', 'food'],
      'Sports & Auto Magazines': ['sports', 'auto', 'technology'],
      'News & Politics Magazines': ['crossword', 'puzzle', 'business'],
      'Lifestyle & Fashion Magazines': ['monthly', 'travel', 'parenting'],
      'Newspapers': ['edition'],
    },
};

/** The store's demo items, by department — every one with a photo. */
const CS_CATS: SpecCat[] = [
  { name: 'Soft Drinks', color: '#e4572e', icon: '🥤', items: ['Cola 500ml', 'Lemon-Lime Soda 500ml', 'Orange Soda 500ml', 'Sparkling Water 500ml', 'Still Water 600ml', 'Iced Tea Lemon 500ml', 'Cloudy Lemonade 500ml', 'Cola 1.5L', 'Lemon Soda 330ml', 'Energy Drink 250ml', 'Tonic Water 6-pack', 'Orange Juice 1L', 'Ginger Beer 4-pack'] },
  { name: 'Milk & Dairy', color: '#3b6fd4', icon: '🥛', items: ['Whole Milk 1L', 'Semi-Skimmed Milk 1L', 'Chocolate Milk 250ml', 'Salted Butter 250g', 'Greek Yogurt 150g', 'Yogurt Drink 250ml', 'Double Cream 250ml', 'Cheese Snack 4-pack'] },
  { name: 'Beer & Cider', color: '#7a4fd4', icon: '🍺', items: ['Lager 440ml Can', 'IPA 330ml Bottle', 'Cider 500ml Can', 'Stout 440ml Can', 'Alcohol-Free Lager 330ml', 'Radler Citrus 330ml', 'Craft Lager 4-pack', 'Red Wine Mini 187ml', 'Lager 12-pack', 'IPA 6-pack'] },
  { name: 'Salty Snacks', color: '#d4a017', icon: '🍿', items: ['Sea Salt Crisps 32g', 'Salt & Vinegar Crisps 32g', 'Tortilla Chips 100g', 'Salted Peanuts 50g', 'Salted Pretzels 45g', 'Sweet Popcorn 40g', 'Beef Jerky 25g', 'Rice Crackers 30g', 'Trail Mix 40g', 'Nachos & Dip 100g'] },
  { name: 'Candy & Chocolate', color: '#c2185b', icon: '🍫', items: ['Milk Chocolate Bar 45g', 'White Chocolate Bar 45g', 'Gummy Bears 100g', 'Sour Worms 100g', 'Mint Chews 50g', 'Caramel Wafer', 'Nougat Bar', 'Jelly Beans 40g', 'Peanut Butter Cups 2-pack', 'Black Licorice 5 oz'] },
  { name: 'Coffee & Tea', color: '#7a4f2a', icon: '☕', items: ['Ground Coffee 200g', 'Instant Coffee 50g', 'Tea Bags 40-pack', 'Green Tea 20-pack', 'Herbal Tea 20-pack', 'Hot Chocolate Sachets 5-pack', 'Chai Latte 8-pack', 'Coffee Creamer 250g', 'Iced Coffee 250ml'] },
  { name: 'Hot Food', color: '#e8a33d', icon: '🌭', items: ['Hot Dog', 'Corn Dog', 'Taquitos 6-pack', 'Loaded Nachos Tray', 'Pepperoni Pizza Slice', 'Chicken Wings 6pc', 'Sausage Roll', 'Steak Pie', 'Samosa 2-pack', 'Mac & Cheese Cup'] },
  { name: 'Pantry Essentials', color: '#8a9a5b', icon: '🥫', items: ['Corn Flakes 500g', 'Cereal Bar 6-pack', 'Wholegrain Bread 800g', 'Sourdough Loaf', 'Bagels 6-pack', 'Chicken Soup 400g', 'Baked Beans 200g', 'Tuna Chunks 80g', 'Chickpeas 400g', 'Chopped Tomatoes 400g', 'Pasta Sauce 350g', 'Spaghetti 500g', 'Basmati Rice 1kg', 'Peanut Butter Smooth 350g', 'Instant Noodles 65g'] },
  { name: 'Household', color: '#6d4c41', icon: '🧻', items: ['Batteries AA 4-pack', 'Batteries AAA 4-pack', 'Lighter', 'Phone Charging Cable', 'Kitchen Roll 2 Rolls', 'Bin Bags 10-pack', 'Hand Soap 100ml', 'Dish Sponge 3-pack'] },
  { name: 'Deli', color: '#c62828', icon: '🥪', items: ['BLT Sandwich', 'Chicken Wrap', 'Turkey Slices 150g', 'Cheese & Ham Toastie', 'Turkey Club Sandwich', 'Italian Sub 6 in', 'Chicken Salad Cup', 'Hummus 200g'] },
  { name: 'Fresh Produce', color: '#4caf50', icon: '🍎', items: ['Fuji Apples 4-pack', 'Bananas 1kg', 'Navel Oranges 6-pack', 'Red Apples 1kg', 'Blueberries 150g', 'Seedless Grapes 500g', 'Lemons 4-pack', 'Clementines 1kg'] },
  { name: 'Fountain & Frozen Drinks', color: '#4cc3e6', icon: '🧊', items: ['Fountain Cola 32 oz', 'Fountain Root Beer 22 oz', 'Cherry Slushie 16 oz', 'Blue Raspberry Slushie 24 oz', 'Frozen Cherry Lemonade 16 oz', 'Frozen Piña Colada 12 oz'] },
  { name: 'Bakery', color: '#b5651d', icon: '🍩', items: ['Choc Chip Cookies 300g', 'Chocolate Cookies Pack', 'Oat Raisin Cookies 250g', 'Blueberry Muffins 4-pack', 'Cinnamon Rolls 4-pack', 'Apple Turnovers 4-pack', 'Donuts 5-pack', 'Jaffa Cakes 12-pack', 'Madeleines 6-pack'] },
  { name: 'Auto Care', color: '#9e9e9e', icon: '🚗', items: ['Motor Oil 5W-30 5L', 'Wiper Blades Pair', 'Car Wax 500ml', 'Car Wash Shampoo 2L', 'Tire Inflator 12V', 'Jump Starter 600A', 'Ice Scraper'] },
  { name: 'Health & Beauty', color: '#8e24aa', icon: '💊', items: ['Bandages 100pc', 'First Aid Kit 60pc', 'Pain Reliever 500mg 24pc', 'Antacid Chewables 96pc', 'Allergy Tablets 30pc', 'Cough Syrup 100ml', 'Vitamin C 1000mg 60pc', 'Multivitamin 60 Tabs', 'Shampoo 400ml', 'Toothpaste 100ml', 'Roll-on Deodorant', 'Soap Bar 4-pack', 'Body Lotion 400ml', 'Shower Gel 500ml'] },
  { name: 'Seasonal', color: '#00bcd4', icon: '🎉', items: ['Christmas Wreath 40cm', 'Advent Calendar', 'Halloween Pumpkin Decor', 'Birthday Balloons 20pc', 'Party Banner', 'Confetti 3-pack', 'Gift Wrap Roll 30m', 'Greeting Cards 8pc'] },
  { name: 'Magazines & Newspapers', color: '#607d8b', icon: '📰', items: ['Magazine Special', 'Bestseller Novel', 'Travel Guide', 'Cookbook Hardcover', 'Crossword Puzzle Book', 'Daily Newspaper', 'Sunday Newspaper'] },
];

/** One colour per department: it fills the department's shelves and colours its category chip — the categories are the source. */
const CS_COLORS: Record<string, string> = Object.fromEntries(CS_CATS.map((c) => [c.name, c.color]));

export function cornerStoreSpec(): Spec {
  const elements: SpecEl[] = [];

  /* ---------- walls: the plan's outline, then its partitions --------------- */
  const wall = (pts: [number, number][], height?: number) =>
    elements.push({
      type: 'wall', shape: 'polyline', label: '', geometry: pts,
      ...(height ? { meta: JSON.stringify({ height }) } : {}),
    });
  // The plan's outline, broken where the entrance is: a double door in the front
  // wall. The restrooms sit in a block of their own at the back-left, each with
  // its door onto the shop floor.
  wall([[0.3, 0.3], [6.88, 0.3], [6.88, 3.32], [15.6, 3.32], [15.6, 12.9], [11.6, 12.9]]);
  wall([[10.12, 12.9], [0.3, 12.9], [0.3, 0.3]]);
  wall([[0.3, 3.32], [2.47, 3.32]]);
  wall([[3.32, 3.32], [3.6, 3.32]]);
  wall([[4.45, 3.32], [6.88, 3.32]]);
  // the black unit along the right wall behind the checkout
  wall([[3.48, 0.3], [3.48, 3.32]]);
  wall([[15.42, 9.12], [15.42, 12.79]], 1.8);

  /* ---------- areas: service rooms, fixtures, the checkout counter --------- */
  // Fixtures that hold no products are grey areas that name themselves (a marker beside each
  // drew its pin over the shelf next to it): the microwave, the cup dispensers, the lottery
  // terminal, the ATM. The checkout counter is the plan's grey L, with its registers marked on it.
  const zone = (x: number, y: number, w: number, h: number, label: string, color: string, department: string = label) =>
    elements.push({ type: 'zone', shape: 'rect', geometry: { x, y, w, h, rot: 0 }, label, color, meta: JSON.stringify({ department }) });
  const zonePoly = (pts: [number, number][], label: string, color: string, department: string = label) =>
    elements.push({ type: 'zone', shape: 'polygon', geometry: pts, label, color, meta: JSON.stringify({ department }) });
  zone(0.3, 0.3, 3.18, 3.02, "Men's Restroom", CS_RESTROOM);
  zone(3.48, 0.3, 3.4, 3.02, "Women's Restroom", CS_RESTROOM);
  zonePoly([[12.37, 9.08], [14.25, 7.48], [14.9, 8.13], [13.27, 9.42], [13.27, 12.88], [12.37, 12.88]], 'Checkout', CS_COUNTER);
  zone(8.73, 4.95, 2.54, 3.05, '', CS_COUNTER, 'Coffee & Tea');
  zone(14.62, 4.23, 0.83, 0.86, 'Microwave', CS_COUNTER);
  zone(12.27, 3.46, 0.5, 0.77, 'Cups', CS_COUNTER);
  zone(14.62, 6.13, 0.83, 0.88, 'Cups', CS_COUNTER);
  zone(13.93, 12.05, 0.9, 0.7, 'Lotto', CS_COUNTER);
  zone(8.68, 12.05, 0.79, 0.7, 'ATM', CS_COUNTER);

  // points of interest — created AFTER the areas so the markers (and their
  // labels) sit on top and stay selectable
  elements.push({ type: 'entrance', shape: 'point', geometry: { x: 10.86, y: 12.9 }, label: 'Entrance' });
  elements.push({ type: 'exit', shape: 'point', geometry: { x: 10.86, y: 12.9 }, label: 'Exit' });
  elements.push({ type: 'poi', shape: 'point', geometry: { x: 9.43, y: 6.47 }, label: 'Coffee Station' });
  elements.push({ type: 'poi', shape: 'point', geometry: { x: 12.88, y: 10.25 }, label: 'Register 2' });
  elements.push({ type: 'poi', shape: 'point', geometry: { x: 12.88, y: 11.87 }, label: 'Register 1' });

  /* ---------- shelves: EVERY shelf is one titled group --------------------- */
  // [label, department, centre x, centre y, run length, depth, rotation, face, height]
  // A run is a long rect (a vertical run is rot 90; the checkout arm's cells
  // are turned 38°); `face` is the side shoppers stand on (N/S/E/W): the
  // group's pin goes a quarter-depth in from it.
  const groups: { label: string; cat: string; cx: number; cy: number; len: number; depth: number; rot: number; face: string; height?: number }[] = [];
  const g = (label: string, cat: string, cx: number, cy: number, len: number, depth: number, rot: number = 0, face: string = 'C', height?: number) =>
    groups.push({ label, cat, cx, cy, len, depth, rot, face, height });
  g('Cola, Root Beer & Soda', 'Soft Drinks', 0.805, 5.715, 2.03, 0.75, 90, 'E', 2);
  g('Water, Juice & Sports Drinks', 'Soft Drinks', 0.805, 7.75, 2.04, 0.75, 90, 'E', 2);
  g('Lager, Pilsner & Light Beer', 'Beer & Cider', 0.805, 9.765, 1.99, 0.75, 90, 'E', 2);
  g('Ale, Cider & Hard Seltzer', 'Beer & Cider', 0.805, 11.755, 1.99, 0.75, 90, 'E', 2);
  g('Milk, Yogurt & Cheese', 'Milk & Dairy', 7.445, 3.845, 1.15, 0.77, 0, 'S', 0.95);
  g('Deli Sandwiches', 'Deli', 8.76, 3.845, 1.48, 0.77, 0, 'S', 0.95);
  g('Apples, Oranges & Bananas', 'Fresh Produce', 10.125, 3.845, 1.25, 0.77, 0, 'S', 0.95);
  g('Fountain Drinks', 'Fountain & Frozen Drinks', 11.51, 3.845, 1.52, 0.77, 0, 'S', 0.95);
  g('Fountain Sodas & Frozen Drinks', 'Fountain & Frozen Drinks', 13.46, 3.845, 1.38, 0.77, 0, 'S', 0.95);
  g('Cookies & Muffins', 'Bakery', 14.8, 3.845, 1.3, 0.77, 0, 'S', 0.95);
  g('Slushies & Frozen Drinks', 'Fountain & Frozen Drinks', 15.035, 5.55, 1.04, 0.83, 90, 'W', 0.95);
  g('Cereal & Breakfast Bars', 'Pantry Essentials', 4.37, 6.0325, 3.5, 0.525, 0, 'N');
  g('Bread & Buns', 'Pantry Essentials', 7.235, 6.0325, 2.23, 0.525, 0, 'N');
  g('Potato Chips', 'Salty Snacks', 4.37, 6.5575, 3.5, 0.525, 0, 'S');
  g('Tortilla Chips & Pretzels', 'Salty Snacks', 7.235, 6.5575, 2.23, 0.525, 0, 'S');
  g('Batteries, Lighters & Chargers', 'Household', 2.425, 6.295, 1.05, 0.39, 90, 'W', 1.5);
  g('Wreaths & Holiday Décor', 'Seasonal', 8.54, 6.295, 1.05, 0.38, 90, 'E', 1.5);
  g('Chocolate & Candy Bars', 'Candy & Chocolate', 4.37, 8.2125, 3.5, 0.525, 0, 'N');
  g('Gummy Candy & Peanut Butter Cups', 'Candy & Chocolate', 7.235, 8.2125, 2.23, 0.525, 0, 'N');
  g('Hard Candy & Licorice', 'Candy & Chocolate', 4.37, 8.7375, 3.5, 0.525, 0, 'S');
  g('Chewy Candy & Sour Candy', 'Candy & Chocolate', 7.235, 8.7375, 2.23, 0.525, 0, 'S');
  g('Balloons & Party Supplies', 'Seasonal', 2.425, 8.475, 1.05, 0.39, 90, 'W', 1.5);
  g('Donuts & Snack Cakes', 'Bakery', 8.54, 8.475, 1.05, 0.38, 90, 'E', 1.5);
  g('Canned Soup, Beans & Vegetables', 'Pantry Essentials', 4.37, 10.4125, 3.5, 0.525, 0, 'N');
  g('Pasta, Rice & Peanut Butter', 'Pantry Essentials', 7.235, 10.4125, 2.23, 0.525, 0, 'N');
  g('Motor Oil & Wiper Blades', 'Auto Care', 3.2, 10.9375, 1.16, 0.525, 0, 'S');
  g('Car Wash & Tire Shine', 'Auto Care', 4.365, 10.9375, 1.17, 0.525, 0, 'S');
  g('First Aid & Pain Relief', 'Health & Beauty', 5.535, 10.9375, 1.17, 0.525, 0, 'S');
  g('Vitamins & Cold Medicine', 'Health & Beauty', 6.7, 10.9375, 1.16, 0.525, 0, 'S');
  g('Soap, Deodorant & Toothpaste', 'Health & Beauty', 7.815, 10.9375, 1.07, 0.525, 0, 'S');
  g('Paper Towels & Trash Bags', 'Household', 2.425, 10.675, 1.05, 0.39, 90, 'W', 1.5);
  g('Gift Wrap & Greeting Cards', 'Seasonal', 8.54, 10.675, 1.05, 0.38, 90, 'E', 1.5);
  g('Coffee & Tea', 'Coffee & Tea', 10.7, 5.7125, 1.525, 1.14, 90, 'W', 0.95);
  g('K-Cup Pods & Instant Coffee', 'Coffee & Tea', 10.7, 7.2375, 1.525, 1.14, 90, 'W', 0.95);
  g('Hot Dogs', 'Hot Food', 12.906844, 9.227144, 0.6065, 0.9, -38, 'N', 0.95);
  g('Hot Dogs & Corn Dogs', 'Hot Food', 13.400533, 8.841432, 0.6065, 0.9, -38, 'N', 0.95);
  g('Hot Dogs & Taquitos', 'Hot Food', 13.894222, 8.45572, 0.6065, 0.9, -38, 'N', 0.95);
  g('Nachos & Quesadillas', 'Hot Food', 14.387911, 8.070008, 0.6065, 0.9, -38, 'N', 0.95);
  g('News & Politics Magazines', 'Magazines & Newspapers', 12.225, 10.565, 1.47, 0.29, 90, 'W', 1.2);
  g('Lifestyle & Fashion Magazines', 'Magazines & Newspapers', 12.225, 12.025, 1.45, 0.29, 90, 'W', 1.2);
  g('Celebrity & Entertainment Magazines', 'Magazines & Newspapers', 3.01, 12.555, 1.58, 0.39, 0, 'N', 1.2);
  g('Food & Home Magazines', 'Magazines & Newspapers', 4.525, 12.555, 1.45, 0.39, 0, 'N', 1.2);
  g('Sports & Auto Magazines', 'Magazines & Newspapers', 6, 12.555, 1.5, 0.39, 0, 'N', 1.2);
  g('Newspapers', 'Magazines & Newspapers', 7.515, 12.555, 1.53, 0.39, 0, 'N', 1.2);

  for (const gr of groups) {
    elements.push({
      type: 'shelf',
      shape: 'rect',
      // unrounded: two touching runs differ by less than a micron as it is, and rounding
      // could otherwise turn that into a millimetre's overlap
      geometry: { x: gr.cx - gr.len / 2, y: gr.cy - gr.depth / 2, w: gr.len, h: gr.depth, rot: gr.rot },
      label: gr.label,
      color: CS_COLORS[gr.cat], // the department's colour: shelf, area and chip agree
      meta: JSON.stringify({
        department: gr.cat,
        planWidth: Math.round(Math.max(0.8, Math.min(4, gr.len)) * 10) / 10,
        ...(gr.height ? { height: gr.height } : {}),
      }),
    });
  }

  /* ---------- catalogue: the departments' own items, with photos ----------- */
  const products: { name: string; category: string; brand: string; image?: string }[] = [];
  for (const c of CS_CATS) {
    for (const base of c.items) {
      products.push({ name: base, category: c.name, brand: BRANDS[products.length % BRANDS.length], image: PHOTOS[base] ?? '' });
    }
  }

  /* ---------- stock: every item faces on the shelf that names it ----------- */
  // A shopper searching any item must land in a group — an item with no facing
  // lists as "out of stock" in the viewer. An item goes to the shelf of its
  // department whose title — plus the words CS_HINTS gives a title — shares
  // the most words with its name; one whose name points at no title goes to
  // the emptiest shelf of its department. Each group's first item carries its
  // ONE map pin, the rest are planogram-only facings spread along the shelf
  // and staggered across the levels. (The generated SKUs are stocked the same
  // way, by demo-catalog.mjs's SHELF_WORDS.)
  const words = (text: string) => text.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2).map((w) => w.replace(/s$/, ''));
  const titles = groups.map((gr) => new Set([...words(gr.label), ...((CS_HINTS[gr.cat] ?? {})[gr.label] ?? []).flatMap((x) => [...words(x)])]));
  const load: number[] = groups.map(() => 0);
  const shelfFor = (item: { name: string; category: string }): number => {
    let best = -1;
    let bestScore = 0;
    groups.forEach((gr, i) => {
      if (gr.cat !== item.category) return;
      const score = words(item.name).filter((w) => titles[i].has(w)).length;
      if (score > bestScore || (score > 0 && score === bestScore && load[i] < load[best])) [best, bestScore] = [i, score];
    });
    if (best < 0) groups.forEach((gr, i) => { if (gr.cat === item.category && (best < 0 || load[i] < load[best])) best = i; });
    load[best] += 1;
    return best;
  };
  const mine: number[][] = groups.map(() => []);
  products.forEach((p, i) => mine[shelfFor(p)].push(i));
  // a group no item chose takes one off the fullest shelf of its department: a
  // group without an item of its own would share a pin's item with another
  groups.forEach((gr, i) => {
    if (mine[i].length) return;
    const donor = mine.reduce((best, items, j) => (j !== i && groups[j].cat === gr.cat && items.length > 1 && (best < 0 || items.length > mine[best].length) ? j : best), -1);
    const item = donor >= 0 ? mine[donor].pop() : undefined;
    if (item != null) mine[i].push(item);
  });
  const locations: Spec['locations'] = [];
  /** A point on a run: `along` (0..1) of its length, `across` (0..1) of its depth, in the rect's own frame. */
  const onRun = (gr: { cx: number; cy: number; len: number; depth: number; rot: number }, along: number, across: number) => {
    const a = (gr.rot * Math.PI) / 180;
    const dx = (along - 0.5) * gr.len;
    const dy = (across - 0.5) * gr.depth;
    return {
      x: +(gr.cx + dx * Math.cos(a) - dy * Math.sin(a)).toFixed(3),
      y: +(gr.cy + dx * Math.sin(a) + dy * Math.cos(a)).toFixed(3),
    };
  };
  const FACE: Record<string, [number, number]> = { N: [0, -1], S: [0, 1], E: [1, 0], W: [-1, 0] };
  /** Where a run's group pin sits across its depth: a quarter-depth in from the
   *  face shoppers stand on (a pin in the middle of a run is as near one long
   *  edge as the other and would anchor on an arbitrary one). */
  const across = (gr: { face: string; rot: number }) => {
    const a = (gr.rot * Math.PI) / 180;
    const [wx, wy] = FACE[gr.face];
    return Math.sin(a) * wx - Math.cos(a) * wy > 0 ? 0.25 : 0.75;
  };
  groups.forEach((gr, gi) => {
    const pinSpan = Math.round(Math.max(0.8, Math.min(4, gr.len)) * 10) / 10;
    const at = across(gr);
    const items = mine[gi];
    locations.push({ product: items[0], ...onRun(gr, 0.5, at), level: 2, w: 1, pinW: pinSpan, pinH: 0.3, groupPin: 1 });
    const n = Math.max(1, items.length - 1);
    items.slice(1).forEach((p, j) => {
      locations.push({ product: p, ...onRun(gr, (j + 0.5) / n, at), level: (j % 3) + 1, w: 1, pinW: 0.3, groupOnly: 1 });
    });
  });

  return {
    slug: 'convenience-store-example', name: 'Convenience Store Example', address: '12 Corner Street',
    description:
      'Convenience-store example traced from a store plan: a cooler wall of soft drinks and beer, the Dairy to Fresh Cookies counter, fountain drinks and slushies, three gondolas of groceries, snacks and candy with Promo end-caps, a coffee station, magazines by the door and a hot-dog and nacho checkout. Every shelf is one titled group — the map shows ONE pin per group, the items live only inside its planogram.',
    hours: '6am–11pm daily', floorName: 'Shop floor', w: CS_W, h: CS_H,
    elements, categories: CS_CATS, products, locations, skuPrefix: 'CNV', skuPad: 4, layoutVersion: 4,
  };
}

interface SpecEl {
  type: string;
  shape: 'rect' | 'polygon' | 'point' | 'polyline';
  geometry: unknown;
  label: string;
  color?: string;
  meta?: string;
}
interface SpecCat {
  name: string;
  color: string;
  icon: string;
  items: string[];
}
interface Spec {
  slug: string;
  name: string;
  address: string;
  description: string;
  hours: string;
  floorName: string;
  w: number;
  h: number;
  elements: SpecEl[];
  categories: SpecCat[];
  products: { name: string; category: string; brand: string; price?: number; image?: string }[];
  locations: { product: number; x: number; y: number; level?: number; w?: number; pinW?: number; pinH?: number; groupOnly?: number; groupPin?: number }[];
  skuPrefix: string;
  skuPad?: number;
  /** Which layout version this spec is. Bump ONE example's version (here and
   *  in backend/scripts/demo-specs.mjs) when its layout or SKU scheme changes:
   *  that store alone is rebuilt on the next boot. Names none: LAYOUT_VERSION. */
  layoutVersion?: number;
}



/**
 * The layout version of a spec that names none of its own (parity with
 * backend/scripts/demo-catalog.mjs). The version a store was laid out under is
 * kept under `seed:layout:<slug>`; a present store laid out under another
 * version is rebuilt — which is also what retires a loaded catalogue, since
 * its rows go with the rebuild. So change a spec's own `layoutVersion`, not
 * this: the other examples then keep their catalogues.
 */
const LAYOUT_VERSION = 3;
const layoutVersionOf = (spec: Spec) => spec.layoutVersion ?? LAYOUT_VERSION;
const layoutKey = (slug: string) => `seed:layout:${slug}`;
/**
 * Set while an example store is being laid out: it holds the time the build
 * started. The public API holds shoppers' requests off the store until it is
 * gone. Without it, a request reading the store between its old rows going and
 * its new ones landing got an empty store — which the edge cache then served
 * for five minutes and a shopper's offline copy kept for a day ("0 items").
 */
const buildingKey = (slug: string) => `seed:building:${slug}`;
/** A build this old had its isolate die under it: the next boot takes it over. */
const BUILD_STALE_MS = 5 * 60_000;
/** How long a request waits on a build in progress before it says to try again. */
export const REBUILD_WAIT_MS = 8_000;
const BUILD_POLL_MS = 250;
/** A store's generated catalogue is recorded as loaded under this key (scripts/load-demo-catalog.mjs writes it). */
const catalogKey = (slug: string) => `seed:catalog:${slug}`;
/** A generated catalogue's facings carry their place along the shelf (meta.u — see demo-catalog.mjs); the demo's own facings never do. */
const OWNED_FACINGS = "json_extract(meta, '$.u') IS NULL";

const skuOf = (spec: Spec, i: number) => `${spec.skuPrefix}-${String(i + 1).padStart(spec.skuPad ?? 3, '0')}`;

/** Is an example store being laid out (again) right now? */
export async function storeIsBuilding(env: Env, slug: string): Promise<boolean> {
  const row = await first(env, 'SELECT value FROM app_settings WHERE key = ?', buildingKey(slug));
  return !!row && Date.now() - Number(row.value) < BUILD_STALE_MS;
}

/**
 * Wait for a store's build to finish: true once the store can be read whole,
 * false if it is still being laid out after `waitMs`. A caller that gets false
 * must not read the store — answer "try again", with a status nothing caches.
 */
export async function waitForBuild(env: Env, slug: string, waitMs = REBUILD_WAIT_MS): Promise<boolean> {
  for (let waited = 0; ; waited += BUILD_POLL_MS) {
    if (!(await storeIsBuilding(env, slug))) return true;
    if (waited >= waitMs) return false;
    await new Promise((resolve) => setTimeout(resolve, BUILD_POLL_MS));
  }
}

/**
 * Take the build lock for an example store. Won outright when no build is
 * recorded; a build recorded BUILD_STALE_MS ago is taken for abandoned and
 * taken over by a compare-and-set, so of two isolates trying at once only one
 * wins. A build in progress is left to the request that started it — two
 * rebuilds interleaving would leave the second's deletions under the first's
 * inserts.
 */
async function takeBuildLock(env: Env, slug: string): Promise<boolean> {
  const now = Date.now();
  const key = buildingKey(slug);
  const fresh = await env.DB.prepare('INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO NOTHING').bind(key, String(now)).run();
  if (Number(fresh.meta?.changes ?? 0) > 0) return true;
  const current = await first(env, 'SELECT value FROM app_settings WHERE key = ?', key);
  if (!current || now - Number(current.value) < BUILD_STALE_MS) return false;
  const took = await env.DB.prepare('UPDATE app_settings SET value = ? WHERE key = ? AND value = ?').bind(String(now), key, String(current.value)).run();
  return Number(took.meta?.changes ?? 0) > 0;
}

/**
 * Every catalogue item must face somewhere (parity with demo-specs.mjs).
 * The specs stock each category's items across that category's shelf groups;
 * anything the grouping left out is added here as a planogram-only facing on
 * the nearest group — its own department's, else the first shelf. Returns
 * how many were added (0 for the specs as written).
 */
export function stockEverything(spec: Spec): number {
  const shelves = spec.elements.filter((e) => e.type === 'shelf');
  const facing = new Set(spec.locations.map((l) => l.product));
  let added = 0;
  spec.products.forEach((p, i) => {
    if (facing.has(i)) return;
    const shelf = shelves.find((e) => JSON.parse(e.meta ?? '{}').department === p.category) ?? shelves[0];
    if (!shelf) return;
    const { x, y, w, h } = shelf.geometry as { x: number; y: number; w: number; h: number };
    spec.locations.push({ product: i, x: x + w / 2, y: y + h / 2, level: 1, w: 1, pinW: 0.3, groupOnly: 1 });
    facing.add(i);
    added++;
  });
  return added;
}

/**
 * A cheap change signal for a present store's photos: a fingerprint of
 * every photo url the spec assigns, in catalogue order. A mismatch means the
 * spec's picks — or the url scheme itself — changed since the store was last
 * synced. It is kept in app_settings, so the usual cold start costs one tiny
 * read instead of the whole catalogue.
 */
async function photoFingerprint(spec: Spec): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(spec.products.map((p) => p.image ?? '').join('\n')));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}
const photoSyncKey = (slug: string) => `seed:photos:${slug}`;
const markPhotosInSync = (env: Env, spec: Spec, print: string) =>
  run(
    env,
    'INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    photoSyncKey(spec.slug),
    print
  );

/**
 * Bring a present store's product photos up to date WITHOUT rebuilding it
 * (parity with the node seeder's repointPhotos). A photo picked later — or
 * the move of the whole set from static files into the media table — only
 * changes an url, so the rows are updated in place and product ids stay put
 * (deep links keep working). Only urls of the demo's own photo set are ever
 * replaced: a photo the owner uploaded, or one they removed, is left alone.
 * The one exception is a store's FIRST sync (none recorded yet): it was
 * seeded before photos were tracked, so its empty photo fields are filled too.
 */
async function repointPhotos(env: Env, spec: Spec, storeId: string, firstSync: boolean): Promise<number> {
  // only the demo's own items are looked at: a loaded catalogue (120,000 SKUs
  // without photos) is left out by its first SKU
  const marker = await first(env, 'SELECT value FROM app_settings WHERE key = ?', catalogKey(spec.slug));
  const fromSku = marker ? String(JSON.parse(String(marker.value)).fromSku ?? '') : '';
  const rows = await all(env, 'SELECT id, sku, image_url FROM products WHERE store_id = ? AND sku < ?', storeId, fromSku);
  const bySku = new Map(rows.map((r) => [String(r.sku), r]));
  const updates: D1PreparedStatement[] = [];
  spec.products.forEach((p, i) => {
    const cur = bySku.get(skuOf(spec, i));
    const image = p.image ?? '';
    const vacant = firstSync && cur?.image_url === '' && image !== '';
    if (cur && cur.image_url !== image && (!!demoPhotoUrl(cur.image_url) || vacant)) {
      updates.push(env.DB.prepare('UPDATE products SET image_url = ? WHERE id = ?').bind(image, cur.id));
    }
  });
  for (const update of chunks(updates, 50)) await env.DB.batch(update);
  await markPhotosInSync(env, spec, await photoFingerprint(spec));
  return updates.length;
}

async function seedExample(env: Env, spec: Spec, ownerEmail: string, ownerName: string): Promise<void> {
  const stray = stockEverything(spec);
  if (stray) console.log(`[boot] ${spec.name}: ${stray} catalogue items had no facing — added to a group`);
  const ownerId = await ensureDemoOwner(env, ownerEmail, ownerName, `${spec.slug}-demo`);
  // What the store already has, read before anything is written — and before
  // its rows are made sure of: a mismatch of the floor's size means the spec
  // grew and the seeded layout is stale, so it gets wiped and rebuilt (parity
  // with the node seed script's rebuild signal).
  const prior = await first(
    env,
    `SELECT s.id AS store_id, s.owner_id AS owner_id, f.id AS floor_id, f.width_m AS w, f.height_m AS h
     FROM floors f JOIN stores s ON s.id = f.store_id WHERE s.slug = ? ORDER BY f.level LIMIT 1`,
    spec.slug
  );
  const storeId = prior?.store_id as string | undefined;
  const floorId = prior?.floor_id as string | undefined;
  const shelfRow = floorId ? await first(env, "SELECT COUNT(*) AS n FROM map_elements WHERE floor_id = ? AND type = 'shelf'", floorId) : null;
  const shelves = Number(shelfRow?.n ?? 0);
  // A store can be left stale three ways: half-seeded (shelves + products
  // written, pins never inserted — an older seed version's work), seeded by
  // an older spec (its pin count no longer matches this spec's), or laid out
  // under another layout/SKU version. The skip-when-present check below
  // would keep it frozen forever, so rebuild — but only while the store is
  // still the demo's own (a user-claimed store is left as its owner made it).
  // Only the demo's own facings are counted: a loaded catalogue's facings are
  // not part of the layout, and go with it when it is rebuilt.
  const locRow = floorId ? await first(env, `SELECT COUNT(*) AS n FROM product_locations WHERE floor_id = ? AND ${OWNED_FACINGS}`, floorId) : null;
  const demoOwned = String(prior?.owner_id ?? '') === String(ownerId);
  // From here on the slug is the demo's own: free, or held by its account. A
  // store another account holds is theirs — its dimensions are not a "size
  // change" to rebuild on, and an empty one is not the demo's to fill.
  if (prior && !demoOwned) return;
  const laidOut = await first(env, 'SELECT value FROM app_settings WHERE key = ?', layoutKey(spec.slug));
  const layoutChanged = laidOut?.value !== String(layoutVersionOf(spec));
  const locDrift = Number(locRow?.n ?? 0) !== spec.locations.length;
  const sizeChanged = !!prior && (Math.abs(Number(prior.w) - spec.w) > 0.01 || Math.abs(Number(prior.h) - spec.h) > 0.01);
  const stale = sizeChanged || locDrift || layoutChanged;
  if (shelves > 0 && !stale) {
    // present: keep it, but bring its photos up to date in place. Changed
    // photos used to trigger a rebuild — which threw away every product id
    // (and deep link to them) for the sake of a new url
    const synced = await first(env, 'SELECT value FROM app_settings WHERE key = ?', photoSyncKey(spec.slug));
    if (synced?.value !== (await photoFingerprint(spec))) {
      const n = await repointPhotos(env, spec, storeId!, synced?.value === undefined);
      if (n) console.log(`[boot] ${spec.name}: ${n} product photos updated in place`);
    }
    // …and its listing: a store seeded under an earlier name or description takes its spec's
    await syncStoreListing(env, storeId!, spec);
    return; // already present — idempotent
  }
  if (shelves > 0) {
    console.log(`[boot] ${spec.name} ${sizeChanged ? 'spec changed' : locDrift ? `stale pins (${locRow?.n} vs ${spec.locations.length})` : 'layout version changed'} — rebuilding layout`);
  }
  // One build at a time, and the flag shoppers' requests wait on goes up
  // before the store's first row does — so no store is ever read without it
  if (!(await takeBuildLock(env, spec.slug))) {
    console.log(`[boot] ${spec.name} is being laid out by another request — leaving it to it`);
    return;
  }
  // the store and its floor are made sure of only now (a first seed), and the
  // floor's size brought to the spec's
  const built = await ensureStore(env, ownerId, {
    slug: spec.slug, name: spec.name, address: spec.address,
    description: spec.description, hours: spec.hours, floorName: spec.floorName, w: spec.w, h: spec.h,
  });
  const newStoreId = built.id;
  const newFloorId = built.floorId;
  // a rebuilt store keeps its row: its listing follows its spec (a first seed's was written whole)
  if (prior) await syncStoreListing(env, newStoreId, spec);

  const elements: ElemRow[] = spec.elements.map((e, z) => [
    newId(), newFloorId, e.type, e.shape, JSON.stringify(e.geometry), e.label, e.color ?? '', e.meta ?? '{}', z + 1,
  ]);
  const catRows: unknown[][] = [];
  const catIds: Record<string, string> = {};
  for (const c of spec.categories) {
    const id = newId();
    catIds[c.name] = id;
    catRows.push([id, newStoreId, c.name, c.color, c.icon]);
  }
  const prodRows: ProdRow[] = [];
  const locRows: LocRow[] = [];
  const prodIds = spec.products.map((p, i) => {
    const id = newId();
    const price = p.price ?? Math.round((1.49 + ((i * 61) % 2400) / 100) * 100) / 100;
    prodRows.push([
      id, newStoreId, catIds[p.category], p.name, p.brand, skuOf(spec, i), '', '', price, p.image ?? '',
    ]);
    return id;
  });
  const specLevels = 3;
  for (const l of spec.locations) {
    locRows.push([newId(), prodIds[l.product], newFloorId, l.x, l.y, JSON.stringify({
      shelf_level: l.level ?? (l.product % specLevels) + 1,
      w: l.w ?? 1,
      ...(l.pinW != null ? { pinW: l.pinW } : {}),
      ...(l.pinH != null ? { pinH: l.pinH } : {}),
      ...(l.groupOnly ? { groupOnly: 1 } : {}),
      ...(l.groupPin ? { groupPin: 1 } : {}),
    })]);
  }

  // a clean slate, taken in one go: the store as it was (and whatever an
  // abandoned build left half-written) goes here — the catalogue with it
  await env.DB.batch([
    env.DB.prepare('DELETE FROM product_locations WHERE floor_id = ?').bind(newFloorId),
    env.DB.prepare('DELETE FROM products WHERE store_id = ?').bind(newStoreId),
    env.DB.prepare('DELETE FROM categories WHERE store_id = ?').bind(newStoreId),
    env.DB.prepare('DELETE FROM map_elements WHERE floor_id = ?').bind(newFloorId),
    env.DB.prepare('DELETE FROM app_settings WHERE key = ?').bind(catalogKey(spec.slug)),
    env.DB.prepare('UPDATE stores SET description = ?, hours = ? WHERE id = ?').bind(spec.description, spec.hours, newStoreId),
  ]);
  await insertAll(env, ELEMENT_SQL, elements);
  // shelves without an explicit planogram length draw at the 3 m auto length
  // (see the frontend's computeShelfLayout) — no blanket override
  await insertAll(env, 'INSERT INTO categories (id, store_id, name, color, icon) VALUES (?, ?, ?, ?, ?)', catRows);
  await insertAll(env, PRODUCT_SQL, prodRows);
  await insertAll(env, LOCATION_SQL, locRows);
  // the store is whole: recorded as laid out, and let off for shoppers to read, in the same breath
  await env.DB.batch([
    env.DB.prepare('INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .bind(photoSyncKey(spec.slug), await photoFingerprint(spec)),
    env.DB.prepare('INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .bind(layoutKey(spec.slug), String(layoutVersionOf(spec))),
    env.DB.prepare('DELETE FROM app_settings WHERE key = ?').bind(buildingKey(spec.slug)),
  ]);
  console.log(`[boot] seeded ${spec.name}: ${spec.elements.length} elements, ${spec.products.length} products (${spec.locations.length} pinned)`);
}

/** Seed the example stores (Walmart Example, Home Depot Example, Convenience Store
 *  Example). Retires demo maps from databases that already seeded older
 *  examples — slug deletions cascade, and only while a demo account still
 *  owns the store; per-store idempotency keeps the boot check cheap. Safe to
 *  race. */
export async function seedDemoMaps(env: Env): Promise<void> {
  await ensureDemoOwner(env);
  for (const slug of [
    'sunrise-grocers',
    'freshmart-downtown',
    'annex-market',
    'harbor-warehouse',
    'megamart-central',
    'maple-corner',
    'grand-mart',
  ]) {
    await deleteDemoStore(env, slug);
  }
  await seedExample(env, walmartSpec(), 'walmart@storemap.demo', 'Walmart Demo');
  await seedExample(env, homeDepotSpec(), 'homedepot@storemap.demo', 'Home Depot Demo');
  await seedExample(env, cornerStoreSpec(), 'corner@storemap.demo', 'Corner Store Demo');
  // nothing further to announce: each seed, rebuild and retirement has logged
  // its own line, and a boot that found all three in place logs nothing
}

/* ══════════════════════════════════════════════════════════════════════════
   Demo product photos: scripts/fetch-demo-photos.mjs (Open Food Facts) and
   backend/scripts/fetch-demo-photos-cc.mjs (openly-licensed photos) write
   the mapping to demo-photos.json — with generated packshot fallbacks. The
   urls in it (/media/<file>) are stored images: scripts/load-demo-photos.mjs
   copies the files of backend/demo-products into the `media` table (see
   media.ts). An item the scripts couldn't source plans as a diagram tile.
   ══════════════════════════════════════════════════════════════════════════ */
import photoMap from '../../backend/scripts/demo-photos.json';

const PHOTOS = photoMap as Record<string, string>;

/** Remove a demo store wholesale — used to retire old examples from databases
 *  that already seeded them. Matched on the slug *and* a demo account as the
 *  owner: a slug this seeder dropped may since have been taken by a customer's
 *  own store (their "Harbor Warehouse"), which must survive the boot. */
async function deleteDemoStore(env: Env, slug: string): Promise<void> {
  const st = await first(
    env,
    `SELECT s.id AS id FROM stores s JOIN users u ON u.id = s.owner_id
     WHERE s.slug = ? AND u.provider = 'dev' AND u.email LIKE '%@storemap.demo'`,
    slug
  );
  if (!st) return;
  await env.DB.batch([
    env.DB.prepare('DELETE FROM product_locations WHERE floor_id IN (SELECT id FROM floors WHERE store_id = ?)').bind(st.id),
    env.DB.prepare('DELETE FROM floor_snapshots WHERE floor_id IN (SELECT id FROM floors WHERE store_id = ?)').bind(st.id),
    env.DB.prepare('DELETE FROM map_elements WHERE floor_id IN (SELECT id FROM floors WHERE store_id = ?)').bind(st.id),
    env.DB.prepare('DELETE FROM products WHERE store_id = ?').bind(st.id),
    env.DB.prepare('DELETE FROM categories WHERE store_id = ?').bind(st.id),
    env.DB.prepare('DELETE FROM floors WHERE store_id = ?').bind(st.id),
    env.DB.prepare('DELETE FROM store_members WHERE store_id = ?').bind(st.id),
    env.DB.prepare('DELETE FROM stores WHERE id = ?').bind(st.id),
  ]);
  console.log(`[boot] retired demo store ${slug}`);
}

