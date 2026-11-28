/**
 * Data file containing the structured menu for Isaiah Sixty Creations.
 */
import { MenuItem } from './types';
import { CATEGORIES, BASE_MENU_ITEMS } from './menu-catalog';
import afangSoupImg from './assets/images/Menu/Afang Soup.jpg';
import bunsImg from './assets/images/Menu/Buns .jpg';
import chickenImg from './assets/images/Menu/Chicken .jpg';
import chickenPieImg from './assets/images/Menu/Chicken Pie.jpg';
import ebaImg from './assets/images/Menu/Eba.jpg';
import egusiSoupImg from './assets/images/Menu/Eguisi Soup.jpg';
import eggRollImg from './assets/images/Menu/Egg roll.jpg';
import friedRiceImg from './assets/images/Menu/Fried Rice.jpeg';
import goatMeatImg from './assets/images/Menu/Goat Meat.jpg';
import meatpieImg from './assets/images/Menu/Meatpie.jpg';
import moinmoinImg from './assets/images/Menu/Moinmoin.jpeg';
import pepperedChickenImg from './assets/images/Menu/Peppered Chicken.jpg';
import poundoYamImg from './assets/images/Menu/Poundo Yam.jpg';
import samosaImg from './assets/images/Menu/Samosa.jpg';
import sausageRollImg from './assets/images/Menu/Sausage Roll.jpg';
import springRollsImg from './assets/images/Menu/Spring rolls .jpg';
import vegetableSoupImg from './assets/images/Menu/Vegetable Soup.jpeg';
import whiteRiceImg from './assets/images/Menu/White rice.jpg';
import friedFishImg from './assets/images/Menu/Fried Fish.jpg';
import puffPuffImg from './assets/images/Menu/Puff-Puff.jpg';
import turkeyImg from './assets/images/Menu/Turkey.jpg';
import chinChinImg from './assets/images/Menu/Chin Chin.jpg';
import chinChin300gImg from './assets/images/Menu/Chin 300g.jpeg';
import chinChin700gImg from './assets/images/Menu/Chin 700g.jpeg';
import chinChin1500gImg from './assets/images/Menu/Chin 1500g.jpeg';
import chinChinAllSizesImg from './assets/images/Menu/Chin All 3.jpeg';

export { CATEGORIES };

const MENU_IMAGE_MAP: Record<string, string> = {
  'meat-goat': goatMeatImg,
  'meat-chicken': chickenImg,
  'meat-turkey': turkeyImg,
  'meat-fish': friedFishImg,
  'pastry-sausage-roll': sausageRollImg,
  'pastry-buns': bunsImg,
  'pastry-meat-pie': meatpieImg,
  'pastry-chicken-pie': chickenPieImg,
  'rice-fried': friedRiceImg,
  'side-moinmoin': moinmoinImg,
  'side-white-rice': whiteRiceImg,
  'chops-chin-chin': chinChinImg,
  'chops-spring-roll': springRollsImg,
  'chops-samosa': samosaImg,
  'chops-puff-puff': puffPuffImg,
  'chops-peppered-chicken': pepperedChickenImg,
  'chops-egg-roll': eggRollImg,
  'soup-vegetable': vegetableSoupImg,
  'soup-egusi': egusiSoupImg,
  'soup-afang': afangSoupImg,
  'swallow-eba': ebaImg,
  'swallow-poundo': poundoYamImg
};

// Complete menu item listings enriched with bundled dish photos
export const MENU_ITEMS: MenuItem[] = BASE_MENU_ITEMS.map((item) => ({
  ...item,
  imageUrl: MENU_IMAGE_MAP[item.id]
}));

export interface ChinChinPictureItem {
  id: string;
  url: string;
  title: string;
  caption: string;
  dateAdded?: string;
  isUserAdded?: boolean;
}

export interface ChinChinSizeSpecification {
  id: '300g' | '700g' | '1500g';
  weight: string; // '300g', '700g', '1500g'
  header: string; // Header for this size
  subHeader: string;
  badge: string;
  price: number;
  servings: string;
  packaging: string;
  highlights: string[];
  description: string;
  defaultPictures: ChinChinPictureItem[];
}

export const CHIN_CHIN_SIZES_DATA: ChinChinSizeSpecification[] = [
  {
    id: '300g',
    weight: '300g',
    header: '300g Snack Pack',
    subHeader: 'Single or couple snack',
    badge: '300g',
    price: 17.50,
    servings: '1 - 2 people',
    packaging: 'Pouch bag (300g)',
    highlights: [
      'Resealable bag keeps snacks fresh and crunchy',
      'Great for quick snacking and gifts',
      'Freshly made with butter, nutmeg, and vanilla'
    ],
    description: 'Crunchy bite-sized pastry bites seasoned with real butter, nutmeg, and vanilla.',
    defaultPictures: [
      {
        id: 'pic-300g-comparison',
        url: chinChin300gImg,
        title: '300g Bag Size Comparison',
        caption: '300g pouch bag shown beside a standard 15 oz can for size comparison.'
      },
      {
        id: 'pic-all-sizes-1',
        url: chinChinAllSizesImg,
        title: 'All Sizes Together',
        caption: 'All three bag sizes (300g, 700g, 1500g) side by side in one picture.'
      }
    ]
  },
  {
    id: '700g',
    weight: '700g',
    header: '700g Family Bag',
    subHeader: 'Medium sharing size',
    badge: '700g',
    price: 27.50,
    servings: '4 - 6 people',
    packaging: 'Medium bag (700g)',
    highlights: [
      'Great for sharing at home or the office',
      'Airtight bag keeps snacks crunchy for weeks',
      'Eligible for nationwide shipping'
    ],
    description: 'Packed in a secure bag to stay fresh and crunchy. Great for family sharing.',
    defaultPictures: [
      {
        id: 'pic-700g-comparison',
        url: chinChin700gImg,
        title: '700g Bag Size Comparison',
        caption: '700g bag shown beside a standard 15 oz can for size comparison.'
      },
      {
        id: 'pic-all-sizes-2',
        url: chinChinAllSizesImg,
        title: 'All Sizes Together',
        caption: 'All three bag sizes (300g, 700g, 1500g) side by side in one picture.'
      }
    ]
  },
  {
    id: '1500g',
    weight: '1500g',
    header: '1500g Party Bag (1.5 kg)',
    subHeader: 'Large party size (1.5 kg)',
    badge: '1500g',
    price: 48.50,
    servings: '10 - 15 people',
    packaging: 'Jumbo bag (1500g / 1.5kg)',
    highlights: [
      'Best value for parties, events, and birthdays',
      'Feeds 10 to 15 people',
      'Eligible for nationwide shipping'
    ],
    description: 'Our largest size for parties, birthdays, weddings, church events, and family gatherings.',
    defaultPictures: [
      {
        id: 'pic-1500g-comparison',
        url: chinChin1500gImg,
        title: '1500g Bag Size Comparison',
        caption: '1500g jumbo bag shown beside a standard 15 oz can for size comparison.'
      },
      {
        id: 'pic-all-sizes-3',
        url: chinChinAllSizesImg,
        title: 'All Sizes Together',
        caption: 'All three bag sizes (300g, 700g, 1500g) side by side in one picture.'
      }
    ]
  }
];

