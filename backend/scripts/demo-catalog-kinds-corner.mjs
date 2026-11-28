/**
 * Kinds of product for the Convenience Store example that the grocery and
 * hardware vocabularies do not have — the things a convenience store sells
 * over its counters. See demo-catalog-kit.mjs for the kind.
 */
import { kind, SINGLE } from "./demo-catalog-kit.mjs";

// a made-to-order sandwich: the filling is its flavour, the bread its grade
kind("deliSandwich",
  "|Turkey|Ham|Roast Beef|Tuna Salad|Chicken Salad|Egg Salad|Pastrami|Caprese|Veggie|Italian|BLT|Cheese|Provolone|Swiss|Cheddar|Pesto|Avocado",
  "Sandwich|Wrap|Panini|Sub Sandwich|Ciabatta Sandwich|Flatbread Wrap|Croissant Sandwich|Hoagie|Club Sandwich",
  "Half|Whole|6 in|8 in|12 in", SINGLE, [3.99, 9.99]);

kind("fountainDrink",
  "|Cola|Diet Cola|Cherry Cola|Vanilla Cola|Lemon-Lime|Orange|Grape|Root Beer|Dr Pepper|Mountain Dew|Strawberry|Fruit Punch|Sweet Tea|Lemonade|Orangeade|Blue Raspberry|Mango",
  "Fountain Drink|Fountain Soda|Frozen Drink",
  "Small 16 oz|Medium 22 oz|Large 32 oz|X-Large 44 oz", SINGLE, [1.29, 3.49]);

kind("slushie",
  "|Cherry|Blue Raspberry|Watermelon|Cola|Mango|Strawberry|Sour Apple|Grape|Piña Colada|Lemonade|Fruit Punch|Orange|Cotton Candy",
  "Slushie|Frozen Slushie|Italian Ice",
  "Small 12 oz|Medium 16 oz|Large 24 oz|X-Large 32 oz", SINGLE, [1.29, 3.49]);

// a periodical: the issue is its flavour, its genre its grade
kind("magazine",
  "|Special Issue|Collector's Edition|Anniversary Issue|Holiday Issue|Double Issue|Print Edition|Current Issue",
  "Celebrity Magazine|Entertainment Magazine|Food Magazine|Home Magazine|Sports Magazine|Auto Magazine|News Magazine|Politics Magazine|Lifestyle Magazine|Fashion Magazine|Health Magazine|Business Magazine|Technology Magazine|Travel Magazine|Parenting Magazine|Puzzle Magazine|Weekly Magazine|Monthly Magazine",
  "1-Count|2-Pack", SINGLE, [3.99, 14.99]);

kind("newspaper",
  "|Sunday Edition|Weekday Edition|Saturday Edition|Early Edition|Final Edition|Local Edition|National Edition",
  "Newspaper|Sunday Newspaper|Daily Newspaper",
  "1-Count", SINGLE, [2.5, 6.5]);
