'use strict';
// Leyenda de casillas:
//  #  pared              .  suelo (se puede soltar cualquier cosa)
//  C  mesada             X  tabla de cortar     S  hornalla (empieza con sartén)
//  T  cajón de tomates   L  cajón de lechugas   M  cajón de carne   B  cajón de pan
//  W  fregadero          R  estante de platos limpios
//  P  ventanilla de platos sucios               D  entrega          G  basura
//  1-4 punto de aparición del chef 1-4 (es suelo)

const RECIPES = {
  salad:  { name: 'Ensalada',             items: ['lettuce', 'tomato'],         time: 60000, reward: 20 },
  burger: { name: 'Hamburguesa',          items: ['bread', 'meat'],             time: 75000, reward: 30 },
  deluxe: { name: 'Hamburguesa completa', items: ['bread', 'meat', 'lettuce'],  time: 90000, reward: 40 },
};

const LEVELS = [
  {
    name: 'Nivel 1: Ensaladas',
    recipes: ['salad'],
    duration: 150000,
    orderEvery: 16000,
    plates: 3,
    rows: [
      '##############',
      '#CTCLCCXCXCCR#',
      '#............#',
      '#..1......2..#',
      '#....CCCC....#',
      '#....CCCC...D#',
      '#..3......4..#',
      '#............#',
      '#GCCWPCCCCCCC#',
      '##############',
    ],
  },
  {
    name: 'Nivel 2: Hamburguesas',
    recipes: ['salad', 'burger'],
    duration: 180000,
    orderEvery: 18000,
    plates: 4,
    rows: [
      '##############',
      '#CTLCXXCCSSCR#',
      '#............#',
      '#.1........2.#',
      '#M...CCCC...D#',
      '#B...CCCC...C#',
      '#.3........4.#',
      '#............#',
      '#GCCWPCCCCCCC#',
      '##############',
    ],
  },
  {
    name: 'Nivel 3: Cocina dividida',
    recipes: ['salad', 'burger', 'deluxe'],
    duration: 210000,
    orderEvery: 20000,
    plates: 4,
    rows: [
      '##############',
      '#TLMBXC#CSSRD#',
      '#......C.....#',
      '#.1....C...2.#',
      '#......C.....#',
      '#X.....C....G#',
      '#.3....C...4.#',
      '#......C.....#',
      '#GCCCXC#CWPCC#',
      '##############',
    ],
  },
];

module.exports = { LEVELS, RECIPES };
