/**
 * Shared authoritative menu pricing catalog (pure TypeScript, no image/asset imports).
 * Imported by both the React frontend (src/data.ts) and the Express backend (server.ts)
 * so server-side order validation always computes prices from a single source of truth.
 */
import { MenuItem, FoodCategory } from './types';

export const CATEGORIES: { name: FoodCategory; icon: string; description: string }[] = [
  {
    name: 'Meats',
    icon: 'Beef',
    description: 'Seasoned meat and poultry dishes'
  },
  {
    name: 'Rice',
    icon: 'ChefHat',
    description: 'West African rice favorites'
  },
  {
    name: 'Soups',
    icon: 'Soup',
    description: 'Traditional homemade soups'
  },
  {
    name: 'Small chops',
    icon: 'Cookie',
    description: 'Finger foods and party snacks'
  },
  {
    name: 'Pastries',
    icon: 'Croissant',
    description: 'Fresh baked pies and rolls'
  },
  {
    name: 'Sides',
    icon: 'Utensils',
    description: 'Side dishes to complete your meal'
  },
  {
    name: 'Swallows',
    icon: 'CircleDot',
    description: 'Traditional swallows for soups'
  }
];

export const BASE_MENU_ITEMS: Omit<MenuItem, 'imageUrl'>[] = [
  // MEATS
  {
    id: 'meat-goat',
    name: 'Goatmeat',
    category: 'Meats',
    unit: '2 litres',
    price: 150.00,
    description: 'Tender goat meat slow-cooked with peppers, onions, and spices.'
  },
  {
    id: 'meat-chicken',
    name: 'Chicken',
    category: 'Meats',
    unit: '1 doz',
    price: 40.00,
    description: 'Seasoned chicken pieces, grilled or fried.'
  },
  {
    id: 'meat-turkey',
    name: 'Turkey',
    category: 'Meats',
    unit: '1 doz',
    price: 41.00,
    description: 'Crispy seasoned turkey wings and drumettes.'
  },
  {
    id: 'meat-fish',
    name: 'Fried Fish',
    category: 'Meats',
    unit: '1 doz',
    price: 60.00,
    description: 'Seasoned fish cutlets, fried until crispy on the outside.'
  },

  // PASTRIES
  {
    id: 'pastry-sausage-roll',
    name: 'Sausage Roll',
    category: 'Pastries',
    unit: '0.5 dozen',
    price: 12.50,
    description: 'Golden puff pastry filled with seasoned sausage meat.'
  },
  {
    id: 'pastry-buns',
    name: 'Buns',
    category: 'Pastries',
    unit: '1 dozen',
    price: 15.00,
    description: 'Sweet fried buns, crispy outside and soft inside.'
  },
  {
    id: 'pastry-meat-pie',
    name: 'Meat Pie',
    category: 'Pastries',
    unit: '0.5 dozen',
    price: 25.00,
    description: 'Flaky pastry filled with seasoned minced beef, potatoes, and carrots.'
  },
  {
    id: 'pastry-chicken-pie',
    name: 'Chicken Pie',
    category: 'Pastries',
    unit: '0.5 dozen',
    price: 30.00,
    description: 'Flaky pastry filled with seasoned chicken and vegetables.'
  },

  // RICE
  {
    id: 'rice-jollof',
    name: 'Jollof Rice',
    category: 'Rice',
    unit: '1 liter',
    price: 60.00,
    description: 'Classic smoky Jollof rice cooked in a seasoned tomato and pepper base.'
  },
  {
    id: 'rice-fried',
    name: 'Fried Rice',
    category: 'Rice',
    unit: '1 liter',
    price: 80.00,
    description: 'Rice stir-fried with mixed vegetables, liver, and chicken.'
  },

  // SIDES
  {
    id: 'side-moinmoin',
    name: 'Moinmoin',
    category: 'Sides',
    unit: '1 dozen',
    price: 36.00,
    description: 'Steamed bean pudding made with peppers, onions, and boiled eggs.'
  },
  {
    id: 'side-white-rice',
    name: 'White Rice',
    category: 'Sides',
    unit: '1 tray',
    price: 45.00,
    isCustomPrice: true,
    description: 'Fluffy steamed white rice, great with stews and soups.'
  },

  // SMALL CHOPS
  {
    id: 'chops-chin-chin',
    name: 'Chin Chin',
    category: 'Small chops',
    unit: '300g',
    price: 17.50,
    description: 'Crispy fried pastry snack seasoned with nutmeg and vanilla. Available in 300g, 700g, and 1500g.',
    portions: [
      { id: '300g', label: '300g', unit: 'Pouch bag (300g)', price: 17.50 },
      { id: '700g', label: '700g', unit: 'Medium bag (700g)', price: 27.50 },
      { id: '1500g', label: '1500g', unit: 'Jumbo bag (1500g / 1.5kg)', price: 48.50 }
    ]
  },
  {
    id: 'chops-spring-roll',
    name: 'Spring Roll',
    category: 'Small chops',
    unit: '1 dozen',
    price: 24.00,
    description: 'Crispy fried rolls filled with seasoned vegetables and chicken.'
  },
  {
    id: 'chops-samosa',
    name: 'Samosa',
    category: 'Small chops',
    unit: '1 dozen',
    price: 24.00,
    description: 'Crispy pastry triangles filled with spiced minced beef and onions.'
  },
  {
    id: 'chops-puff-puff',
    name: 'Puff-Puff',
    category: 'Small chops',
    unit: '1 tray (40 balls)',
    price: 25.00,
    description: 'Sweet, golden fried dough balls.'
  },
  {
    id: 'chops-peppered-chicken',
    name: 'Peppered Chicken',
    category: 'Small chops',
    unit: '1 dozen',
    price: 30.00,
    description: 'Fried chicken pieces tossed in spicy pepper sauce.'
  },
  {
    id: 'chops-egg-roll',
    name: 'Egg Roll',
    category: 'Small chops',
    unit: '1 dozen',
    price: 36.00,
    description: 'Fried dough roll with a whole boiled egg inside.'
  },

  // SOUPS
  {
    id: 'soup-vegetable',
    name: 'Vegetable Soup',
    category: 'Soups',
    unit: '2 litres',
    price: 100.00,
    description: 'Leafy vegetable soup cooked with meat, fish, and seasonings.'
  },
  {
    id: 'soup-egusi',
    name: 'Egusi Soup',
    category: 'Soups',
    unit: '2 litres',
    price: 80.00,
    description: 'Traditional soup made with ground melon seeds, spinach, and meat.'
  },
  {
    id: 'soup-afang',
    name: 'Afang Soup',
    category: 'Soups',
    unit: '2 litres',
    price: 90.00,
    description: 'Hearty soup made with shredded afang leaves, spinach, and assorted meat.'
  },

  // SWALLOWS
  {
    id: 'swallow-eba',
    name: 'Eba',
    category: 'Swallows',
    unit: '1 roll',
    price: 6.00,
    isCustomPrice: true,
    description: 'Smooth swallow made from cassava flakes (garri).'
  },
  {
    id: 'swallow-poundo',
    name: 'Poundo Yam',
    category: 'Swallows',
    unit: '1 roll',
    price: 8.00,
    isCustomPrice: true,
    description: 'Soft, smooth swallow made from yam flour.'
  },
  {
    id: 'swallow-semo',
    name: 'Semo',
    category: 'Swallows',
    unit: '1 roll',
    price: 7.00,
    isCustomPrice: true,
    description: 'Smooth swallow made from semolina.'
  }
];

export interface ResolvedCatalogItem {
  id: string;
  name: string;
  category: FoodCategory;
  unit: string;
  price: number;
}

const CATALOG_INDEX: Record<string, ResolvedCatalogItem> = (() => {
  const index: Record<string, ResolvedCatalogItem> = {};
  for (const item of BASE_MENU_ITEMS) {
    index[item.id] = {
      id: item.id,
      name: item.name,
      category: item.category,
      unit: item.unit,
      price: item.price
    };
    if (item.portions && item.portions.length > 0) {
      for (const portion of item.portions) {
        const portionId = `${item.id}-${portion.id}`;
        index[portionId] = {
          id: portionId,
          name: `${item.name} (${portion.label})`,
          category: item.category,
          unit: portion.unit,
          price: portion.price
        };
      }
    }
  }
  return index;
})();

export function resolveCatalogItem(itemId: string): ResolvedCatalogItem | null {
  return CATALOG_INDEX[itemId] || null;
}
