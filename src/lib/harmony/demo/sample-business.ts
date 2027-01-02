/**
 * The fixed sample business the public Harmony demo performs for.
 *
 * This is a FICTIONAL real-estate agency, invented for the demo and clearly
 * labeled as such on the page. It exists so a visiting business owner can
 * watch Harmony do the actual job — quote prices, qualify a lead, offer to
 * book a viewing — without the demo ever touching a real company's data.
 *
 * The profile is data, not code paths: the demo prompt builder renders it
 * into the system prompt, and nothing else in the platform reads it.
 */
export interface SampleListing {
  id: string;
  title: string;
  zone: string;
  details: string;
  price: string;
  kind: "sale" | "rent";
}

export interface SampleBusiness {
  name: string;
  tagline: string;
  city: string;
  hours: string;
  listings: SampleListing[];
  policies: string[];
}

export const SAMPLE_BUSINESS: SampleBusiness = {
  name: "Inmobiliaria Brisa Caribe",
  tagline: "Agencia inmobiliaria de demostración (negocio ficticio)",
  city: "Santo Domingo y Punta Cana, República Dominicana",
  hours:
    "Oficina: lunes a sábado, 9:00 a. m. a 6:00 p. m. Harmony responde el WhatsApp 24/7.",
  listings: [
    {
      id: "BC-101",
      title: "Apartamento en Piantini",
      zone: "Piantini, Santo Domingo",
      details: "2 habitaciones, 2 baños, 118 m², parqueo doble, planta full",
      price: "US$185,000",
      kind: "sale",
    },
    {
      id: "BC-102",
      title: "Apartamento en Cocotal Golf & Villas",
      zone: "Punta Cana",
      details: "2 habitaciones, 2 baños, vista al golf, amueblado",
      price: "US$149,000",
      kind: "sale",
    },
    {
      id: "BC-103",
      title: "Villa en Casa de Campo",
      zone: "La Romana",
      details: "4 habitaciones, 4.5 baños, piscina privada, 620 m² de solar",
      price: "US$690,000",
      kind: "sale",
    },
    {
      id: "BC-104",
      title: "Apartamento amueblado en Naco (alquiler)",
      zone: "Naco, Santo Domingo",
      details: "1 habitación, 1.5 baños, amueblado, incluye mantenimiento",
      price: "US$1,100 al mes",
      kind: "rent",
    },
    {
      id: "BC-105",
      title: "Residencial en Cerros de Gurabo",
      zone: "Santiago",
      details: "Casas de 3 habitaciones desde 180 m², entrega en 10 meses",
      price: "desde US$132,000",
      kind: "sale",
    },
  ],
  policies: [
    "Las visitas se agendan con cita; se prefiere avisar con 24 horas, pero Harmony puede ofrecer los horarios disponibles del día siguiente.",
    "Financiamiento disponible con todos los bancos del país; el inicial típico es 20 % y la aprobación inicial se gestiona sin costo.",
    "Los precios publicados son los precios vigentes de lista.",
    "La agencia no cobra comisión al comprador en los proyectos marcados como venta directa.",
  ],
};
