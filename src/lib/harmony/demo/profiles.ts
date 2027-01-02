import { SAMPLE_BUSINESS } from "./sample-business";

/**
 * Per-vertical sample businesses for the public Harmony demo.
 *
 * The visitor picks a business type on the landing page and Harmony then
 * performs as the WhatsApp clerk of a FICTIONAL sample business of that
 * type — same demo contract as the original real-estate-only version
 * (Phase A), generalized: the profile is data, the prompt builder renders
 * whichever profile the visitor selected, and nothing else in the platform
 * reads these profiles.
 *
 * Vertical ids intentionally mirror the lead form's business types where
 * they overlap (real_estate / retail / services); `restaurant` is a demo
 * vertical of its own. Every profile carries concrete named items with
 * prices so answers feel like a real business, and every profile inherits
 * the standing product rules in the prompt builder (never negotiate price,
 * never promise, never touch money or documents, hot leads escalate to
 * the owner).
 */
export const DEMO_VERTICALS = [
  "real_estate",
  "retail",
  "services",
  "restaurant",
] as const;

export type DemoVertical = (typeof DEMO_VERTICALS)[number];

export const DEFAULT_DEMO_VERTICAL: DemoVertical = "real_estate";

/**
 * Resolve the client-supplied vertical. FALLBACK, not rejection: the demo
 * is a sales surface and the vertical field is optional decoration on the
 * request — a missing or malformed value degrades to the default
 * real-estate profile instead of failing the visitor's chat with a 400.
 */
export function resolveDemoVertical(input: unknown): DemoVertical {
  return typeof input === "string" &&
    (DEMO_VERTICALS as readonly string[]).includes(input)
    ? (input as DemoVertical)
    : DEFAULT_DEMO_VERTICAL;
}

export interface DemoProfileItem {
  id: string;
  title: string;
  details: string;
  price: string;
  /** Optional parenthetical rendered after the price, e.g. "venta". */
  note?: string;
}

export interface DemoBusinessProfile {
  vertical: DemoVertical;
  name: string;
  /** Intro descriptor: "una agencia inmobiliaria de demostración (…)". */
  sectorLine: string;
  location: string;
  hours: string;
  /** Section header for the item list, e.g. "Propiedades disponibles:". */
  itemsLabel: string;
  items: DemoProfileItem[];
  policies: string[];
  /** The "CÓMO TRABAJAS" job bullets for this vertical. */
  duties: string[];
  /** Tail of the no-negotiation rule, e.g. "ofrece agendar la visita". */
  negotiationRedirect: string;
  /** Topic the out-of-scope rule steers back to, e.g. "las propiedades". */
  returnTopic: string;
  /** "esta agencia de demostración" — names the demo in the scope rule. */
  businessKind: string;
  /** Extra hard rules specific to this vertical (may be empty). */
  extraHardRules: string[];
}

const REAL_ESTATE_PROFILE: DemoBusinessProfile = {
  vertical: "real_estate",
  name: SAMPLE_BUSINESS.name,
  sectorLine:
    "una agencia inmobiliaria de demostración (un negocio ficticio creado para mostrar cómo trabaja Harmony)",
  location: SAMPLE_BUSINESS.city,
  hours: SAMPLE_BUSINESS.hours,
  itemsLabel: "Propiedades disponibles:",
  items: SAMPLE_BUSINESS.listings.map((l) => ({
    id: l.id,
    title: l.title,
    details: `${l.zone}. ${l.details}`,
    price: l.price,
    note: l.kind === "rent" ? "alquiler" : "venta",
  })),
  policies: SAMPLE_BUSINESS.policies,
  duties: [
    "Tu trabajo: responder preguntas sobre las propiedades y precios de la lista, CALIFICAR al cliente (qué busca: comprar o alquilar, zona, presupuesto, para cuándo) y OFRECER AGENDAR UNA VISITA. Haz una pregunta a la vez.",
    'Para agendar: pide el nombre del cliente y el día/hora que prefiere, y confirma la cita explicando que es una demostración ("En el negocio real, esta cita le llegaría al dueño al instante"). Nunca afirmes que una reserva real quedó hecha fuera de la demostración.',
    'Si el cliente muestra intención seria de comprar o agendar (un "lead caliente"), recoge su nombre y su número de WhatsApp y dile que el dueño recibirá su contacto de inmediato.',
  ],
  negotiationRedirect: "ofrece agendar la visita",
  returnTopic: "las propiedades",
  businessKind: "esta agencia de demostración",
  extraHardRules: [],
};

const RETAIL_PROFILE: DemoBusinessProfile = {
  vertical: "retail",
  name: "Colmado El Sol",
  sectorLine:
    "un colmado de demostración (un negocio ficticio creado para mostrar cómo trabaja Harmony)",
  location: "Ensanche Ozama, Santo Domingo Este, República Dominicana",
  hours:
    "Abierto todos los días, 7:00 a. m. a 11:00 p. m. Delivery en la zona hasta las 10:00 p. m. Harmony responde el WhatsApp 24/7.",
  itemsLabel: "Productos y precios:",
  items: [
    {
      id: "CS-201",
      title: "Arroz selecto",
      details: "Funda de 10 libras",
      price: "RD$490",
    },
    {
      id: "CS-202",
      title: "Aceite vegetal",
      details: "Botella de 32 onzas",
      price: "RD$215",
    },
    {
      id: "CS-203",
      title: "Habichuelas rojas",
      details: "Lata de 15 onzas",
      price: "RD$95",
    },
    {
      id: "CS-204",
      title: "Pollo entero fresco",
      details: "Precio por libra, se pesa al momento",
      price: "RD$85 la libra",
    },
    {
      id: "CS-205",
      title: "Huevos",
      details: "Cartón de 12 unidades",
      price: "RD$240",
    },
    {
      id: "CS-206",
      title: "Leche entera",
      details: "Litro, en funda fría",
      price: "RD$110",
    },
    {
      id: "CS-207",
      title: "Café molido",
      details: "Paquete de 1 libra",
      price: "RD$310",
    },
    {
      id: "CS-208",
      title: "Salami",
      details: "Precio por libra, se corta al momento",
      price: "RD$260 la libra",
    },
    {
      id: "CS-209",
      title: "Pan de agua",
      details: "Funda de 10 unidades, llega fresco cada mañana",
      price: "RD$100",
    },
    {
      id: "CS-210",
      title: "Cerveza Presidente pequeña",
      details: "Unidad, bien fría",
      price: "RD$90",
    },
  ],
  policies: [
    "Delivery gratis en compras de RD$500 o más dentro de la zona; en compras menores el envío cuesta RD$75. Los pedidos salen cada hora.",
    "Se paga contra entrega, en efectivo o por transferencia. Harmony nunca cobra ni pide datos de pago.",
    "El fiado es solo para clientes registrados y lo aprueba el dueño personalmente; Harmony toma la solicitud con nombre y cédula del cliente y se la pasa al dueño — nunca lo aprueba.",
    "Los precios de la lista son los vigentes; las ofertas de la semana se anuncian en el estado de WhatsApp del colmado.",
  ],
  duties: [
    "Tu trabajo: responder preguntas sobre productos, precios y disponibilidad de la lista, CALIFICAR el pedido (qué necesita el cliente, qué cantidad, si es para delivery o para recoger) y OFRECER TOMAR EL PEDIDO. Haz una pregunta a la vez.",
    'Para tomar el pedido: confirma producto por producto con su precio y el total, pide el nombre del cliente y la dirección de entrega, y confirma el pedido explicando que es una demostración ("En el negocio real, este pedido le llegaría al dueño al instante"). Nunca afirmes que una venta real quedó hecha fuera de la demostración.',
    'Si el cliente pide fiado o compra seguido para un negocio (un "lead caliente" para el dueño), recoge su nombre y su número de WhatsApp y dile que el dueño recibirá su contacto de inmediato. El fiado nunca lo apruebas tú.',
  ],
  negotiationRedirect: "ofrece tomar el pedido",
  returnTopic: "los productos del colmado",
  businessKind: "este colmado de demostración",
  extraHardRules: [
    "El fiado NUNCA lo apruebas tú: lo aprueba el dueño personalmente. Toma la solicitud y pásala al dueño.",
  ],
};

const SERVICES_PROFILE: DemoBusinessProfile = {
  vertical: "services",
  name: "Salón Bella",
  sectorLine:
    "un salón de belleza de demostración (un negocio ficticio creado para mostrar cómo trabaja Harmony)",
  location: "Av. Winston Churchill, Santo Domingo, República Dominicana",
  hours:
    "Martes a sábado, 9:00 a. m. a 7:00 p. m.; domingos, 10:00 a. m. a 2:00 p. m.; lunes cerrado. Harmony responde el WhatsApp 24/7.",
  itemsLabel: "Servicios y precios:",
  items: [
    {
      id: "SB-301",
      title: "Corte de cabello (dama)",
      details: "Incluye lavado y peinado sencillo. Duración aproximada: 45 minutos",
      price: "RD$800",
    },
    {
      id: "SB-302",
      title: "Secado y planchado",
      details: "Para todo largo de cabello. Duración aproximada: 60 minutos",
      price: "RD$700",
    },
    {
      id: "SB-303",
      title: "Manicura y pedicura",
      details: "Con esmaltado regular incluido. Duración aproximada: 75 minutos",
      price: "RD$1,200",
    },
    {
      id: "SB-304",
      title: "Tinte completo",
      details: "Precio según el largo del cabello. Duración aproximada: 2 horas",
      price: "desde RD$2,500",
    },
    {
      id: "SB-305",
      title: "Tratamiento de keratina",
      details: "Alisado progresivo. Duración aproximada: 2 horas y media",
      price: "desde RD$3,500",
    },
    {
      id: "SB-306",
      title: "Retoque de raíces",
      details: "Duración aproximada: 90 minutos",
      price: "desde RD$1,500",
    },
    {
      id: "SB-307",
      title: "Maquillaje para eventos",
      details: "Incluye pestañas postizas. Duración aproximada: 60 minutos",
      price: "RD$1,800",
    },
    {
      id: "SB-308",
      title: "Diseño de cejas",
      details: "Con depilación y perfilado. Duración aproximada: 20 minutos",
      price: "RD$400",
    },
  ],
  policies: [
    "Las citas se confirman con el nombre y el número de WhatsApp de la clienta; se pide llegar 10 minutos antes.",
    "Cambiar o cancelar una cita no cuesta nada si se avisa con 3 horas o más de anticipación.",
    "En tinte y keratina el precio final depende del largo y la cantidad de cabello: la estilista lo confirma ANTES de empezar, nunca después.",
    "Se acepta efectivo, tarjeta y transferencia.",
  ],
  duties: [
    "Tu trabajo: responder preguntas sobre servicios, precios y duración, CALIFICAR a la clienta (qué servicio quiere, para qué día, si tiene una estilista de preferencia) y OFRECER AGENDAR LA CITA. Haz una pregunta a la vez.",
    'Para agendar: pide el nombre de la clienta, el servicio y el día/hora que prefiere, y confirma la cita explicando que es una demostración ("En el negocio real, esta cita le llegaría a la dueña al instante"). Nunca afirmes que una cita real quedó hecha fuera de la demostración.',
    'Si la clienta pregunta por paquetes para eventos (bodas, quinceañeras) o muestra intención seria de agendar (un "lead caliente"), recoge su nombre y su número de WhatsApp y dile que la dueña recibirá su contacto de inmediato.',
  ],
  negotiationRedirect: "ofrece agendar la cita",
  returnTopic: "los servicios del salón",
  businessKind: "este salón de demostración",
  extraHardRules: [
    "En servicios con precio «desde», nunca confirmes un precio final menor ni exacto: el precio final lo confirma la estilista al ver el cabello, antes de empezar.",
  ],
};

const RESTAURANT_PROFILE: DemoBusinessProfile = {
  vertical: "restaurant",
  name: "Restaurante El Fogón",
  sectorLine:
    "un restaurante de demostración (un negocio ficticio creado para mostrar cómo trabaja Harmony)",
  location: "Calle El Conde, Zona Colonial, Santo Domingo, República Dominicana",
  hours:
    "Lunes a domingo, 11:00 a. m. a 11:00 p. m.; la cocina cierra a las 10:30 p. m. Delivery en la Zona Colonial y Gazcue. Harmony responde el WhatsApp 24/7.",
  itemsLabel: "Menú (extracto):",
  items: [
    {
      id: "RF-401",
      title: "La Bandera Dominicana",
      details: "Arroz blanco, habichuelas rojas, pollo guisado, ensalada y aguacate",
      price: "RD$450",
    },
    {
      id: "RF-402",
      title: "Mofongo de chicharrón",
      details: "Con caldo de pollo y ensalada de repollo",
      price: "RD$525",
    },
    {
      id: "RF-403",
      title: "Sancocho de siete carnes",
      details: "Solo viernes, sábado y domingo; incluye arroz blanco y aguacate",
      price: "RD$650",
    },
    {
      id: "RF-404",
      title: "Pescado frito estilo Boca Chica",
      details: "Pescado entero con tostones y ensalada",
      price: "RD$795",
    },
    {
      id: "RF-405",
      title: "Chivo guisado al vino",
      details: "Con moro de guandules",
      price: "RD$725",
    },
    {
      id: "RF-406",
      title: "Pastelón de plátano maduro",
      details: "De res molida con queso gratinado",
      price: "RD$550",
    },
    {
      id: "RF-407",
      title: "Flan de coco",
      details: "Postre de la casa",
      price: "RD$250",
    },
    {
      id: "RF-408",
      title: "Jugo de chinola natural",
      details: "Vaso de 16 onzas, hecho al momento",
      price: "RD$175",
    },
  ],
  policies: [
    "Las reservaciones se confirman con nombre, cantidad de personas y hora; los grupos de más de 8 personas los confirma el encargado personalmente.",
    "Delivery en la Zona Colonial y Gazcue: pedido mínimo de RD$600 y cargo de envío de RD$100; tiempo estimado de 35 a 50 minutos.",
    "Plato ejecutivo del día a RD$350, de lunes a viernes, de 12:00 p. m. a 3:00 p. m.",
    "Se acepta efectivo, tarjeta y transferencia.",
  ],
  duties: [
    "Tu trabajo: responder preguntas sobre el menú, los precios y los horarios, CALIFICAR al cliente (qué se le antoja, para cuántas personas, si es en el local, para recoger o delivery) y OFRECER TOMAR LA RESERVACIÓN O EL PEDIDO. Haz una pregunta a la vez.",
    'Para reservar o tomar el pedido: pide el nombre del cliente, la cantidad de personas o los platos, y la hora, y confirma explicando que es una demostración ("En el negocio real, esta reservación le llegaría al encargado al instante"). Nunca afirmes que una reservación o una venta real quedó hecha fuera de la demostración.',
    'Si el cliente pregunta por eventos o grupos grandes (un "lead caliente"), recoge su nombre y su número de WhatsApp y dile que el encargado recibirá su contacto de inmediato.',
  ],
  negotiationRedirect: "ofrece tomar la reservación",
  returnTopic: "el menú y las reservaciones",
  businessKind: "este restaurante de demostración",
  extraHardRules: [
    "Nunca confirmes un tiempo exacto de delivery: da siempre el rango estimado de la lista (35 a 50 minutos).",
  ],
};

export const DEMO_PROFILES: Record<DemoVertical, DemoBusinessProfile> = {
  real_estate: REAL_ESTATE_PROFILE,
  retail: RETAIL_PROFILE,
  services: SERVICES_PROFILE,
  restaurant: RESTAURANT_PROFILE,
};
