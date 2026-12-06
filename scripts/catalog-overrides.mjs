// Ajustes a mano sobre lo que el catálogo deduce del contrato, por operationId. Son los comunes a todos los SDK: los
// de un solo lenguaje (por ejemplo, el nombre de exportación de un enum que choca con un global de JavaScript) van
// en el generador de ese SDK. Cada entrada explica su motivo. El catálogo falla si una entrada nombra una operación
// que no está en el contrato (o que es un alias), o un parámetro de query que la operación no tiene.
//
// Es la copia de los OVERRIDES de scripts/overrides.mjs del SDK de Node (v0.6.1), con el mismo motivo.
//
// Campos de una entrada:
// - queryFija: parámetros de query que el SDK envía siempre, con ese valor.
// - quitarDeQuery: parámetros de query que el método no ofrece al llamador.
// - motivo: por qué existe la entrada.
//
// Una entrada también acepta el cuerpo de su operación tal como venga: el catálogo no exige que sea un objeto ni que
// sus propiedades no choquen con los parámetros de ruta o de query. No dispensa las reglas que impiden perder algo en
// silencio (un cuerpo anulable, un mapa, propertyNames junto a properties), porque ningún campo de una entrada
// reemplaza el cuerpo.

/**
 * @typedef {object} Override
 * @property {Readonly<Record<string, string>>} [queryFija]
 * @property {readonly string[]} [quitarDeQuery]
 * @property {string} motivo
 */

/** @type {Readonly<Record<string, Override>>} */
export const OVERRIDES = {
  respaldos_v1_descargar: {
    queryFija: { formato: 'json' },
    quitarDeQuery: ['formato'],
    motivo:
      'Sin formato=json la API responde 302 con la URL firmada en Location, y seguir esa redirección ' +
      'con Authorization hace que el almacenamiento rechace con 400. Con formato=json la URL viene en ' +
      'el cuerpo (200, con vence), que es lo que el SDK devuelve.',
  },
};
