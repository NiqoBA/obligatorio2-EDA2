/**
 * High-frequency Spanish words (any industry): function words, everyday verbs, nouns, adjectives and
 * courtesy vocabulary. A word in this list is never "distinctive" product vocabulary, even when it
 * appears in the product's cards. Matching is by accent-free 6-letter prefix (so verb forms and
 * plurals are covered: «explicarle», «comunicaré», «disponible»). General list: not tuned to any
 * product or organization.
 */
const WORDS = `
acerca ademas ahora algun alguna alguno ambos antes aquel aquella aqui asi aunque bajo bastante bien
cada casi como con contra cual cuales cualquier cuando cuanto debajo dentro desde despues donde durante
embargo encima entonces entre esta este esto estos estas hacia hasta incluso luego mas menos mientras
mismo mucho mucha muchos muchas nada nadie ningun ninguna nosotros nuestra nuestro otra otro otros otras
para pero poco porque pues quien quienes respecto sino sobre solamente solo tambien tampoco tanto todavia
todo todos usted ustedes vuestro siempre nunca jamas quizas acaso apenas aproximadamente
ser estar tener hacer poder decir ir ver dar saber querer llegar pasar deber poner parecer quedar creer
hablar llevar dejar seguir encontrar llamar venir pensar salir volver tomar conocer vivir sentir tratar
mirar contar empezar esperar buscar existir entrar trabajar escribir perder ocurrir entender pedir
recibir recordar terminar aparecer conseguir comenzar servir sacar necesitar mantener resultar leer caer
cambiar presentar crear abrir considerar acabar convertir ganar formar traer partir aceptar realizar
suponer comprender lograr explicar preguntar tocar reconocer alcanzar dirigir utilizar pagar ayudar
gustar escuchar cumplir ofrecer descubrir intentar usar decidir repetir olvidar valer mostrar ocupar
mover continuar suceder referir acercar dedicar aprender comunicar disponer coordinar revisar enviar
compartir agradecer conversar comentar gestionar confirmar asumir centrar coincidir determinar facilitar
organizar preparar aprovechar preferir interesar importar atender solicitar ubicar profundizar plantear
proponer sugerir indicar avanzar aclarar resolver retomar evaluar valorar analizar entregar contestar
responder retirar corregir interrumpir disculpar permitir incluir mencionar detallar destacar
tuviera tuvieras estuviera estuviese hubiera hubiese habia habian estaba estaban seria serian podria
podrian deberia deberian tengo tiene tienen tenemos puedo puede pueden podemos quiero quiere quisiera
gustaria haya hayan sea sean esten estamos estan vamos voy vengo hago hace hacen dice dicen digo
tiempo vez veces dia dias semana semanas mes meses hora horas minuto minutos momento manana tarde noche
cosa cosas parte partes forma manera lugar persona personas gente mundo trabajo punto puntos grupo
problema pregunta preguntas respuesta respuestas idea ideas tema temas informacion material materiales
experiencia oportunidad interes duda dudas opinion situacion ejemplo ejemplos nombre equipo empresa
cliente clientes usuario usuarios doctor doctora senor senora colega colegas gracias favor disposicion
reunion visita llamada correo mensaje conversacion consulta propuesta resumen documento documentos
documentacion detalle detalles cuenta verdad razon mayoria mitad resto practica caso casos tipo tipos
area areas aspecto aspectos objetivo objetivos paso pasos proceso cuestion cuestiones asunto contexto
bueno buena malo mala grande gran pequeno nuevo nueva viejo mejor peor cierto cierta claro clara
claramente simple sencillo breve brevemente importante especial especialmente general particular
posible necesario necesaria disponible pertinente razonable fundamental interesante excelente directo
directamente primero primera ultimo ultima proximo proxima siguiente anterior actual actualmente
nuevamente realmente justo concreto concreta concretos especifico especifica distinto distinta
diferente diferentes adicional principal completo completa unicamente sencillamente exactamente
habitual habituales comun comunes propio propia varios varias demas tal tales
`;

function fold(s: string): string {
  return s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

/** 6-letter prefixes of the common words of 5+ letters (the key used for product vocabulary). */
export const COMMON_WORD_KEYS: ReadonlySet<string> = new Set(
  WORDS.split(/\s+/)
    .map(fold)
    .filter((w) => w.length >= 5)
    .map((w) => w.slice(0, 6)),
);

/** True when a word (any form) is common Spanish, not distinctive vocabulary. */
export function isCommonWord(word: string): boolean {
  const w = fold(word);
  return w.length < 5 || COMMON_WORD_KEYS.has(w.slice(0, 6));
}
