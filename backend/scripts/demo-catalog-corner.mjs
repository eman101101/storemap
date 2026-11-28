/**
 * The Convenience Store example's shelves, by department — one row per product:
 *
 *     product ~ brands that really make it ~ kind of product [~ min|max price]
 *
 * A convenience store, so its rows are grocery and drink rows plus the few
 * things a convenience store sells that a grocery does not (over its deli,
 * fountain and checkout counters); it shares the grocery vocabulary, and
 * demo-catalog-kinds-corner.mjs has the rest. demo-catalog-kit.mjs explains
 * the row.
 */
import "./demo-catalog-kinds-grocery.mjs";
import "./demo-catalog-kinds-general.mjs";
import "./demo-catalog-kinds-hardware.mjs";
import "./demo-catalog-kinds-corner.mjs";
import { D } from "./demo-catalog-kit.mjs";

export default {
  "Soft Drinks": D(`
-~Coca-Cola|Pepsi|Dr Pepper|RC Cola|Big Red|Faygo|Shasta|Virgil's~cola
-~Sprite|7UP|Starry|Sierra Mist|Faygo|Shasta|Seagram's~lemonLime
-~Mountain Dew|Sun Drop|Mello Yello|Surge|Kickstart|Faygo~citrusSoda
-~A&W|Mug|Barq's|Dad's|IBC|Stewart's|Sprecher|Frostie~rootBeer
-~Canada Dry|Schweppes|Seagram's|Vernors|Ale-8-One|Buffalo Rock|Fever-Tree~gingerAle
-~Fanta|Sunkist|Crush|Minute Maid|Nehi|Faygo|Shasta|Slice~fruitSoda
-~Gatorade|Powerade|BODYARMOR|Propel|Prime|Vitaminwater|Sqwincher|All Sport|Liquid I.V.~sportsDrink
-~Red Bull|Monster|Rockstar|Bang|Celsius|Reign|5-hour Energy|Ghost|Alani Nu|Zoa|Full Throttle|NOS|C4 Energy~energyDrink
-~Coca-Cola|Pepsi|Aquafina|Dasani|Pure Life|Fiji|Smartwater|Evian|Deer Park|Poland Spring|Core Hydration|Essentia|Liquid Death~water
-~LaCroix|Bubly|Spindrift|Polar|Aha|Perrier|San Pellegrino|Topo Chico|Waterloo|Zevia~sparklingWater
-~Tropicana|Minute Maid|Simply|Florida's Natural|Dole|Welch's|Ocean Spray|Mott's|Snapple|Langers|Martinelli's~juice
`),
  "Milk & Dairy": D(`
Milk~Dean's|PET|Borden|Clover|Hood|Darigold|Prairie Farms|Hiland|Mayfield|Turner Dairy|Shenandoah's Pride|Garelick Farms|Crowley|Meadow Gold|Organic Valley|Horizon Organic~milk
Yogurt~Dannon|Yoplait|Chobani|Stonyfield|Light + Fit|Fage|Oikos|Noosa|LALA|Tillamook|Great Value~yogurt
Cheese~Kraft|Sargento|Tillamook|Crystal Farms|Land O Lakes|Borden|Great Value|Cabot~shreddedCheese
Eggs~Land O Lakes|Eggland's Best|Clover|Sauder's|Great Value|Pete & Gerry's|Vital Farms~eggs
Butter~Land O Lakes|Kerrygold|Challenge|Plugrá|Great Value|Cabot|Tillamook~butter
Half & Half~Land O Lakes|Darigold|Hood|PET|Clover|Horizon Organic|Great Value~cream
`),
  "Beer & Cider": D(`
Beer~Budweiser|Coors Banquet|Miller High Life|Corona Extra|Modelo Especial|Yuengling|Pabst Blue Ribbon|Hamm's|Old Milwaukee|Rolling Rock|Stella Artois|Heineken~lagerBeer
Beer~Bud Light|Michelob Ultra|Natural Light|Busch Light|Miller Lite|Coors Light|Keystone Light|Corona Light~lightBeer
Ale~Sierra Nevada|Lagunitas|New Belgium|Dogfish Head|Goose Island|Brooklyn|Sam Adams|Victory|Fat Tire|Blue Moon~ale
Hard Seltzer~White Claw|Truly|Bon & Viv|Michelob Ultra|Corona|High Noon|Vizzy|Topo Chico~seltzer
-~Angry Orchard|Strongbow|Woodchuck|Redd's|Johnny Appleseed|Ciderboys|Austin Eastciders|2 Towns Ciderhouse|Crispin|Magners|Somersby|Rekorderlig|Kopparberg|Bold Rock~cider
-~Twisted Tea|Smirnoff Ice|Bartles & Jaymes|Seagram's Escapes|Mike's Hard|Henry's Hard Sparkling~hardLemonade
`),
  "Deli": D(`
-~Boar's Head|Jimmy John's|Subway|Firehouse Subs|Jersey Mike's|Panera Bread|Potbelly|Wawa|Sheetz|Casey's|Kwik Trip|HoneyBaked Ham|Togo's|Quiznos~deliSandwich
Deli Salad~Boar's Head|Reser's|Taylor Farms|Fresh Express|Garden Fresh|Sara Lee|Hillshire Farm|Marcus's~deliSalad
-~Boar's Head|Hillshire Farm|Oscar Mayer|Butterball|Applegate|Dietz & Watson|Land O'Frost~deliMeat
Deli Cheese~Sargento|Boar's Head|Land O Lakes|Kraft|Crystal Farms|Tillamook~deliCheese
Hummus~Sabra|Boar's Head|Cedar's| Tribe|Ithaca Hummus|Roots~hummus
`),
  "Fresh Produce": D(`
-~Dole|Del Monte|Chiquita|Fyffes|Sunkist|Wonderful|Driscoll's|Stemilt|Grimmway Farms|NatureFresh~treeFruit
-~Dole|Del Monte|Chiquita|Fyffes|Sunkist|Wonderful|Driscoll's|Stemilt|Grimmway Farms|NatureFresh~citrus
-~Dole|Del Monte|Chiquita|Fyffes|Sunkist|Wonderful|Driscoll's|Stemilt|Grimmway Farms|NatureFresh~berries
-~Dole|Del Monte|Chiquita|Fyffes|Sunkist|Wonderful|Driscoll's|Stemilt|Grimmway Farms|NatureFresh~grapes
-~Dole|Del Monte|Chiquita|Fyffes|Sunkist|Wonderful|Driscoll's|Stemilt|Grimmway Farms|NatureFresh~tropical
`),
  "Fountain & Frozen Drinks": D(`
-~Coca-Cola|Pepsi|Dr Pepper|Sprite|Fanta|Mountain Dew|7UP|A&W|Barq's|Mug|Big Red|Faygo|Sunkist|Minute Maid|Snapple~fountainDrink
-~ICEE|Slush Puppie|Slurpee|Frazil|Froster|Sonic~slushie
`),
  "Salty Snacks": D(`
Potato Chips~Lay's|Ruffles|Kettle Brand|Cape Cod|Utz|Herr's|Wise|Pringles~chips
Tortilla Chips~Doritos|Tostitos|On The Border|Mission|Late July|Santitas~tortilla
Pretzels~Rold Gold|Snyder's of Hanover|Utz|Herr's|Flipz|Dot's Homestyle Pretzels~pretzels
Popcorn~Smartfood|SkinnyPop|Angie's|Boomchickapop|Orville Redenbacher's|Jolly Time|LesserEvil~popcornRTE
Cheese Puffs~Cheetos|Utz|Herr's|Pirate's Booty|Andy Capp's~cheesePuffs
Pork Rinds~Utz|Baken-ETS|Pork King|Mac's|Lowrey's~porkRinds
Nuts~Planters|Blue Diamond|Diamond|Emerald|Wonderful|Sahale Snacks|Fisher~nuts
Jerky~Jack Link's|Oberto|Old Wisconsin|Tillamook Country Smoker|Krave|Country Archer~jerky
Meat Sticks~Slim Jim|Jack Link's|Old Wisconsin|Tillamook Country Smoker|Oberto|Klement's~meatSticks
Crackers~Cheez-It|Ritz|Goldfish|Nabisco|Keebler|Lance~sandwichCrackers
`),
  "Candy & Chocolate": D(`
Candy Bar~Snickers|Twix|3 Musketeers|Butterfinger|Milky Way|Baby Ruth|100 Grand|Heath|Take 5|Almond Joy|Mounds~candyBar
Chocolate Bar~Hershey's|Cadbury|Ghirardelli|Lindt|Toblerone|Dove|Milka~chocolateBar
Peanut Butter Cups~Reese's|Justin's|UNREAL|YumEarth~pbCups
Gummy Candy~Haribo|Trolli|Black Forest|Albanese|Welch's|Smart Sweets~gummy
Hard Candy~Jolly Rancher|Life Savers|Werther's Original|Starlight Mints|LemonHeads~hardCandy
Chewy Candy~Starburst|Skittles|Milk Duds|Hi-Chew|Now and Later|Laffy Taffy|Mentos|Airheads|Nerds|Sour Patch Kids~chewyCandy
Licorice~Twizzlers|Red Vines|Haribo|Kenny's|Wiley Wallaby|Vines~licorice
`),
  "Bakery": D(`
Cookies~Chips Ahoy|Oreo|Pepperidge Farm|Grandma's|Famous Amos|Keebler|Lotus|Tate's Bake Shop~cookies
Muffins~Little Debbie|Entenmann's|Thomas'|Hostess|Drake's|Mrs. Freshley's|Cloverhill~muffins
Cinnamon Rolls~Pillsbury|Cinnabon|Little Debbie|Tastykake|General Mills~rolls
Donuts~Hostess|Little Debbie|Entenmann's|Tastykake|Krispy Kreme|Dunkin'~donuts
Snack Cakes~Hostess|Little Debbie|Tastykake|Drake's|Entenmann's|Mrs. Freshley's~snackCakes
`),
  "Coffee & Tea": D(`
Coffee~Folgers|Maxwell House|Dunkin'|Starbucks|Eight O'Clock|Chock full o'Nuts|Café Bustelo|Community Coffee|Green Mountain~groundCoffee
K-Cup Pods~Green Mountain|Dunkin'|Starbucks|Folgers|The Donut Shop|McCafé|Café Bustelo|Swiss Miss~kcup
Instant Coffee~Folgers|Maxwell House|Nescafé|Taster's Choice|Starbucks VIA|Café Bustelo~instantCoffee
Tea~Lipton|Bigelow|Twinings|Celestial Seasonings|Red Rose|Tetley~teaBags
-~Lipton|Snapple|Arizona|Pure Leaf|Gold Peak|Brisk|Red Diamond|Turkey Hill|Milo's~rtdTea
-~Starbucks|Dunkin'|La Colombe|Java Monster|Chameleon|Stok|Super Coffee~rtdCoffee
`),
  "Hot Food": D(`
-~Hillshire Farm|Ball Park|Nathan's Famous|Oscar Mayer|Tyson|Jimmy Dean|Johnsonville|El Monterey|Ruiz|Jose Ole|Tina's|Totino's|Red Baron|Bridgford|State Fair|Campbell's|Stouffer's|Banquet|White Castle|Pillsbury|Sara Lee|Tastykake|Entenmann's|Cloverhill|Mrs. Freshley's|Hormel|Boar's Head|Fratelli Beretta~hotFood
`),
  "Pantry Essentials": D(`
Soup~Campbell's|Progresso|Chunky|Healthy Request|Dinty Moore|Bear Creek~soup
-~Hormel|Stagg|Wolf Brand|Tony's|Campbell's|Hormel Chili~chili
-~Bush's|Goya|Great Value|Van Camp's~cannedBeans
Canned Vegetables~Del Monte|Green Giant|Libby's|Great Value|Kirkland Signature~cannedVeg
Canned Tuna~StarKist|Bumble Bee|Chicken of the Sea|Great Value~tuna
Canned Chicken~Swanson|Hormel|Great Value|Kirkland Signature~cannedChicken
Macaroni & Cheese~Kraft|Velveeta|Annie's|Great Value~macCheese
Rice~Uncle Ben's|Great Value|Mahatma|Minute|Zatarain's~rice
Pasta~Barilla|Ronzoni|Great Value|Mueller's~pasta
-~Ragu|Prego|Great Value|Classico|Hunt's~pastaSauce
Peanut Butter~Jif|Skippy|Peter Pan|Great Value~peanutButter
Bread~Wonder|Nature's Own|Great Value|Sara Lee|Sunbeam~bread
Buns~Wonder|Nature's Own|Sara Lee|King's Hawaiian|Pepperidge Farm|Arnold|Oroweat~buns
Tortillas~Mission|Great Value|Guerrero|Tia Rosa~tortillas
Cereal~Kellogg's|General Mills|Post|Quaker|Kashi|Malt-O-Meal|Nature's Path|Cascadian Farm~coldCereal
Cereal Bars~Nature Valley|Nutri-Grain|Quaker|CLIF|KIND|Fiber One~cerealBars
Oatmeal~Quaker|McCann's|Bob's Red Mill|Nature's Path~hotCereal
Sugar~Domino|Great Value|C&H~sugar
Flour~Pillsbury|Gold Medal|Great Value~flour
`),
  "Household": D(`
-~Duracell|Energizer|Amazon Basics|Rayovac|Panasonic~battery
-~Anker|Belkin|Apple|Samsung|Native Union|Spigen|UGREEN|Amazon Basics~charger
Paper Towels~Bounty|Brawny|Viva|Sparkle|Scott|Great Value~paperTowels
Bath Tissue~Charmin|Angel Soft|Quilted Northern|Cottonelle|Scott|Great Value~bathTissue
Trash Bags~Glad|Hefty|Great Value~trashBags
Dish Soap~Dawn|Palmolive|Great Value~dishSoap
Laundry Detergent~Tide|Gain|All|Arm & Hammer|Great Value~laundryDetergent
-~Clorox|Lysol|Windex|Pine-Sol|Mr. Clean|Febreze~cleaners
-~Ziploc|Glad|Hefty|Great Value~foodStorage
-~Febreze|Glade|Air Wick|Renuzit~airFresh
-~Scrub Daddy|Scotch-Brite|S.O.S|Brillo|Mr. Clean~sponges
`),
  "Auto Care": D(`
Motor Oil~Mobil 1|Castrol|Valvoline|Pennzoil|Quaker State|Shell Rotella|Royal Purple|AMSOIL|Liqui Moly|Havoline~motorOil
Wiper Blades~Bosch|Rain-X|Michelin|ANCO|Valeo|Trico|ACDelco|PEAK~wiperBlades
-~Meguiar's|Turtle Wax|Chemical Guys|Griot's Garage|Mothers|Armor All|Rain-X|303 Products~carCare
-~NOCO|Jump-N-Carry|Stanley|DEWALT|Clore Automotive|Schumacher|BLACK+DECKER~jumpStarter
`),
  "Health & Beauty": D(`
First Aid~Band-Aid|Neosporin|Curad|Johnson & Johnson|3M|Bactine|Medline~firstAid
Pain Relief~Tylenol|Advil|Aleve|Bayer|Excedrin|Motrin|Midol|Goody's~painRelief
Cold & Cough~Vicks|NyQuil|DayQuil|Mucinex|Robitussin|Sudafed|TheraFlu|Delsym|Ricola~coldMedicine
Vitamins~Centrum|Nature Made|Nature's Bounty|One A Day|GNC|Emergen-C|Vitafusion|Kirkland Signature|SmartyPants~vitamins
Body Wash~Dove|Nivea|Olay|Old Spice|Irish Spring|Caress|Aveeno|Neutrogena~bodyWash
Bar Soap~Dove|Dial|Ivory|Irish Spring|Zest|Caress|Aveeno|Cetaphil~barSoap
Deodorant~Dove|Old Spice|Secret|Degree|Right Guard|Arm & Hammer|Mitchum|Ban|Tom's of Maine~deodorant
Toothpaste~Colgate|Crest|Sensodyne|Arm & Hammer|Tom's of Maine|Parodontax|Aquafresh~toothpaste
Shampoo~Head & Shoulders|Pantene|Dove|Garnier|Herbal Essences|Suave|TRESemmé|L'Oréal|Nexxus~shampoo
`),
  "Seasonal": D(`
-~Hallmark|Balsam Hill|National Tree Company|Vickerman|Holiday Time|GE|Philips|Bethlehem Lights|Grandin Road~holiday
-~Party City|Unique|Anagram|Qualatex|Betallic|Amscan|Beistle|Unique Industries~party
-~Hallmark|American Greetings|Papyrus|Paper Source|Spritz|Crayola|Punch Studio~party
`),
  "Magazines & Newspapers": D(`
-~People|TIME|Sports Illustrated|Cosmopolitan|National Geographic|Better Homes & Gardens|Food Network Magazine|Us Weekly|OK!|Star|In Touch|Women's Day|Good Housekeeping|Reader's Digest|Vogue|GQ|Men's Health|Shape|Parents|Southern Living|Real Simple|Forbes|Bloomberg Businessweek|The Economist|Wired|Popular Mechanics|Consumer Reports|Road & Track|Car and Driver|ESPN|Golf Digest~magazine
-~The New York Times|The Wall Street Journal|USA Today|New York Post|Daily News|The Washington Post|Los Angeles Times|Chicago Tribune|Newsday|Financial Times~newspaper
`),
};
