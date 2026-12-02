# Degustaciones de Muérdeme por asesor

Campaña financiada por la empresa: cada asesor activo dispone de cinco hamburguesas para obsequiar a clientes. Son cinco cupos únicos de esta campaña, no una asignación mensual. No se estableció fecha de vencimiento ni restricción adicional de un obsequio por cliente.

## Cómo se utiliza

1. Crear el pedido del cliente y elegir una hamburguesa en el catálogo habitual.
2. Abrir **Degustaciones · ver cupos** y marcar **Aplicar obsequio · incluye hamburguesa y papas**.
3. Elegir simple o doble. Se incluye la porción de papas de 120 g; los retiros de ingredientes siguen disponibles.
4. Si el cliente agrega tocineta o queso extra, cada extra cuesta USD 1 según el catálogo vigente. Las hamburguesas adicionales, bebidas, delivery y papas sueltas se agregan como partidas pagadas normales.
5. Enviar el pedido. El cupo se reserva al guardarse la partida y se consume definitivamente al entregar el pedido.

El asesor consulta únicamente sus cupos. Máster y administración pueden consultar los asesores y cargar un obsequio en un pedido de origen asesor, atribuido al mismo asesor seleccionado. Una venta directa de counter no puede utilizar esos cupos. Counter conserva el configurador normal y no recibe cupos propios.

El resumen muestra disponibles, reservadas, entregadas y los últimos diez registros, con cliente y número de pedido. La cantidad mostrada se consulta al pulsar el botón; el servidor vuelve a comprobar el límite al guardar. Cada hamburguesa configurada se agrega como una partida de una unidad.

## Cupos y comisiones

- Cancelar o retirar una degustación antes de la entrega libera su cupo. Reabrir el pedido debe reservarlo nuevamente; no permite superar cinco.
- Editar o reconstruir las partidas no duplica el uso. Una degustación entregada conserva su consumo aunque después se cancele el pedido; no puede borrarse para recuperar el cupo.
- Repetir un pedido conserva la configuración de la hamburguesa, pero quita el beneficio y cotiza el precio normal. Aplicar otro obsequio requiere seleccionarlo explícitamente.
- La degustación, incluso con extras pagados, no genera estímulo Muérdeme ni consume la condición de primera compra pagada. Una hamburguesa pagada adicional en el mismo pedido sigue siendo elegible con las reglas habituales: actualmente USD 0,30 primera compra válida o USD 0,20 recurrente, una vez por pedido entregado y cobrado.
- No se modifican saldos de premios, comisiones VIVO, pagos ni inventario. Muérdeme continúa sin descuento físico de insumos.

## Arquitectura y auditoría

Las tablas CRM existentes representan beneficios del cliente; `advisor_reward_grants` representa premios y remuneración del asesor. La degustación es gasto comercial de la empresa, con una hamburguesa configurable, no un premio descontado del asesor. Se reutilizan pedidos, catálogo, revisiones, cotización, certificados de preparación y ciclo operativo. Se añade solamente `app_private.muerdeme_tasting_uses`, un registro de usos, sin duplicar productos ni almacenar un saldo paralelo.

El registro enlaza pedido, partida, asesor y cliente. Conserva la cotización y los estados `reserved`, `used` y `released`. No tiene borrado en cascada por partida: el editor existente reconstruye partidas y el historial debe sobrevivir. Cinco posiciones por asesor con índice único parcial, más bloqueo transaccional, impiden sobreasignación. Las funciones de escritura son exclusivas de triggers; el resumen se sirve mediante una consulta acotada y autorizada por rol. La tabla no admite lectura directa por usuarios ni exposición GraphQL; RLS permanece habilitado.

La selección incorpora opcionalmente `tastingAdvisorId`. Tanto cliente como servidor descuentan únicamente el precio de la variante con papas; los extras permanecen cobrados. El servidor comprueba asesor activo, actor autorizado, atribución del pedido, cliente, cantidad y cupo. El precio del catálogo no se modifica. El marcador no autoriza precios arbitrarios ni puede trasladarse a productos VIVO.

Durante la prueba se detectó que el trigger ordinario de precios reemplazaba el importe de una hamburguesa configurada por el precio cero de su adaptador interno fuera de counter. Se excluye esa rama para configuraciones Muérdeme, conservando el guardián canónico posterior que verifica identidad, composición y precio. La migración exige que ese guardián esté activo y que la función previa coincida con la implementación auditada.

Migraciones: `20261202173510_muerdeme_tasting_campaign_v1.sql` y `20261202174825_muerdeme_tasting_private_access_v1.sql`.

## Verificación

- Suite de marcas: 194 pruebas; incluye cotizaciones SQL/cliente de todas las hamburguesas simples y dobles con papas, extras, máximo de cinco, cancelación, reapertura, entrega, reconstrucción de partidas, permisos, repetición y aislamiento de precios VIVO.
- Compilación de producción y revisión de estilo aprobadas.
- Navegador aislado a 390 y 1280 px: obsequio simple/doble con papas, extra cobrado, convivencia con hamburguesa pagada y sin desbordamiento ni errores de consola.
- En Supabase: asesor ve un resumen propio con cinco disponibles; máster ve siete asesores y 35 cupos iniciales; cotización de doble con papas USD 0 y con tocineta extra USD 1. Las verificaciones de lectura no crearon órdenes, pagos ni usos ficticios.
- La prueba de escritura completa se ejecutó en PostgreSQL aislado con los controles existentes de precios, menú e inventario; no constituye una compra real de prueba en producción.
