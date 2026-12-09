# Crudos al preparar — 2026-12-08

## Regla operativa

Desde este cambio, al pasar la orden a **Preparado** (`ready`) se descuentan
los ítems del grupo `raw`, incluidas las UND descompuestas de combos y servicios.
Las cantidades ya cocinadas en el calentador no forman parte del conteo de crudos.
La cantidad consumida deja también de aparecer como compromiso pendiente.

Las bebidas conservan su regla: delivery al salir con el motorizado
(`out_for_delivery`), retiro al entregar al cliente (`delivered`). Salsas y
prefritos mantienen su momento anterior; no se amplía este cambio a esos grupos.

Al despachar o entregar se consume solamente lo que aún falta según los
movimientos `sale_out` no revertidos de la orden. Un conteo entre Preparado y
Entrega no borra esa evidencia ni provoca otro descuento. Las repeticiones de
estado tampoco duplican consumo. Si se omite Preparado, la salida conserva el
respaldo de consumo único. Una cancelación después de cocinar no convierte el
producto cocinado en crudo: no hay devolución automática de ese consumo.

## Implementación y alcance

- Se reutilizan `inventory_movements`, `inventory_planned_flows` y el disparador
  existente de estado. No se crean tablas ni columnas.
- El movimiento temprano es `sale_out` con motivo `order_prepared`.
- El cálculo pendiente usa el historial de consumo por orden/ítem, no el saldo.
- Los compromisos se reconstruyen descontando lo ya consumido.
- Se conservan permisos, bloqueos transaccionales e idempotencia; la función
  auxiliar es privada y de seguridad invocadora, sin ampliación de acceso a datos.
- Stock insuficiente puede quedar negativo. Una falla de configuración produce
  `inventory_sale_sync_failed` con etapa `order_prepared`, sin frenar la orden.
- No se modifican órdenes históricas, pagos, comisiones ni conteos. Las órdenes
  que ya estaban Preparadas antes de instalarlo conservan el respaldo al salir;
  no se aplica retroactividad sobre saldos que pudieron haber sido recontados.

## Verificación

`tests/inventory/ready-consumption.test.mts` ejecuta las funciones PostgreSQL con
el resolvedor existente: crudos y bebidas separados; delivery y retiro; combos;
repeticiones; conteo entre etapas; ampliación positiva; cancelación; salida sin
Preparado; órdenes ya preparadas antes del cambio; negativos y errores sin
bloqueo; permisos y conservación de registros de pagos/comisiones.

También se ejecuta `npm run test:brands` (203 pruebas) y `npm run build`.

Migración: `20261208193605_inventory_raw_consumption_on_ready_v1.sql`.

## Ampliación del 09/12/2026: sustitución automática por prefritos

Migración: `20261209145240_inventory_automatic_prefried_consumption_v1.sql`.

- Para fuentes de producto con vínculo canónico `deduction_stage=kitchen`, el
  consumo prioriza crudos. Si faltan, utiliza prefritos de la misma familia según
  la receta de producción activa de un solo ingrediente. Una receta ambigua,
  mixta, inactiva o sin apertura no se usa automáticamente. No se sustituyen
  ventas de producto crudo (`fulfillment`). No depende de un botón del máster.
- La conversión usa la receta existente: por ejemplo, 12 UND requieren 0,48
  servicios de 25. Solo toma prefritos físicamente disponibles, descontando los
  compromisos activos de otras órdenes y los prefritos vendidos directamente
  en la misma orden. Un faltante restante continúa como negativo de crudos y
  alerta; no bloquea la preparación ni la entrega.
- Los prefritos usados para terminar fritos se consumen al marcar Preparado;
  los vendidos directamente como prefritos mantienen su momento de salida.
  Crudos y prefritos candidatos se bloquean en orden estable antes de calcular
  el reparto. No se convierte ficticiamente prefrito en crudo ni se repite la
  producción de su receta.
- Cada movimiento de sustitución conserva en `notes` el marcador versionado
  `[auto_prefried_v1 raw=... ratio=... qty=... units=...]`, seguido de explicación
  legible. El historial inmutable registra cantidades físicas y equivalencia
  exacta original. El resto pendiente acredita esa equivalencia al crudo sin
  confundirla con servicios prefritos vendidos aparte. Cambios de receta,
  conteos y reintentos no borran esa evidencia. Notas externas se prefijan para
  impedir que suplanten un marcador del motor.
- El máster conserva la visibilidad en Inventario del detalle de la orden:
  **Esta orden necesitaría prefritos** muestra estimación actual, no reserva;
  **Prefritos ya descontados** muestra consumo real. Al consumir se crea un
  evento de seguimiento para máster y administración, sin exigir aprobación.
  El evento informativo no es la fuente de verdad del descuento.
- No hay tablas/columnas nuevas ni recálculo de órdenes históricas. Los conteos
  INV-0571/0573 y la conciliación previa de Bombys no se vuelven a aplicar.

Pruebas adicionales: `automatic-prefried.test.mts` y
`automatic-prefried-ui.test.mts` cubren mezclas, medios servicios, ratios,
reservas, faltantes, conteos entre etapas, ampliaciones, reintentos, ventas
crudas excluidas, permisos y aviso compacto al máster. Se mantiene la suite
de consumo al preparar, de conteos y de marcas.

## Auditoría adicional: referencia de los reconteos (sin modificar)

Esta sección describe el comportamiento previo. Quedó sustituido por
[aprobación de conteos por ítem](INVENTORY_COUNT_APPROVAL_CUTOVER_2026-12-08.md)
tras la autorización posterior del usuario el mismo día.

La presentación de conteos y reconteos aplica inmediatamente `stock_count` al
saldo. La aceptación posterior no aplica otro movimiento. Al solicitar un
reconteo manual o automático se copia `inventory_items.current_stock_units` a
su referencia esperada, que ya incluye el primer conteo no aceptado. Por eso
repetir la primera cifra puede mostrar diferencia cero aunque difiera de la
referencia del conteo original, guardada en su línea padre.

Ejemplo auditado en INV-0562: Bombys, referencia del padre 86 UND, primer conteo
56 UND, referencia del reconteo 56 UND y reconteo 56 UND. La diferencia original
de -30 UND permanece en el padre, pero no se muestra como referencia del hijo.
Separar esa comparación original de los movimientos posteriores y decidir si
la aceptación debe condicionar el saldo es un cambio distinto; esta migración
no altera dicho comportamiento ni reescribe los conteos existentes.

## Corrección del 9 de diciembre: prefritos comprometidos y lectura consistente

Migración: `20261209150549_inventory_protect_pending_prefried_commitments_v1.sql`.

La auditoría de minis encontró 11 servicios físicos y 3 agendados en la orden
4098 para el 12 de diciembre. La capacidad canónica mostraba correctamente 8
libres, pero el consumo automático y el resumen de compromisos solo incluían
flujos `active`: omitían el compromiso agendado que seguía en estado `draft`.
No había consumos automáticos posteriores al conteo INV-0573 en esa auditoría.

- El consumo automático reutiliza `inventory_item_capacity_base_v1` sin entradas,
  excluyendo la propia orden. Protege `draft` y `active` dentro de los 10 días,
  así como otros apartados que ya considera esa función. No reserva inventario
  para eventos a más de 10 días ni suma mercancía que todavía no llegó.
- La demanda directa de prefritos de la propia orden se aparta una sola vez,
  además de los compromisos de otras órdenes. Se recalcula bajo los bloqueos
  existentes al consumir, no se confía en la vista previa anterior.
- `inventory_reporting_workspace_v1` incluye esos mismos compromisos próximos
  en sus cantidades, contadores y eventos. Los lejanos se muestran por separado.
- Máster ve Existencia / Comprometidos / Libres con sus unidades en las tarjetas;
  las tablas de Máster y Administración explicitan horizonte y reposiciones.
- No se actualizan saldos, movimientos históricos, conteos ni órdenes. Se conserva
  el consumo idempotente y el funcionamiento no bloqueante cuando falta mercancía.

Pruebas ejecutables en `automatic-prefried.test.mts` y `stock-breakdown-ui.test.mts`:
11 existentes / 3 agendados / 8 libres; estados y horizonte; reposición futura;
venta mixta; nuevos compromisos después de la vista previa; cancelación; faltantes
detectados por conteo; apartados de eventos; entrega posterior sin doble descuento.

## Planificación de cobertura por fecha (9 de diciembre)

Migración: `20261209151833_inventory_dated_coverage_plan_v1.sql`.

El reporte conserva existencia / comprometidos / libres y añade `coverage_plan`,
calculado en lectura sobre `inventory_items` e `inventory_planned_flows`, sin
tablas ni columnas nuevas. Máster lo recibe en la misma consulta que ya usa.

- Horizonte operativo: 10 días en Máster. Un pedido a cinco días se planifica
  para esa fecha; no se presenta como un faltante físico de hoy.
- Se consideran compromisos `draft` y `active` aún pendientes y apartados de
  eventos; no cantidades ya consumidas ni compromisos cancelados o cumplidos.
- Se suman entradas y producciones activas, con cantidad conocida y llegada
  anterior o igual a la necesidad. Una reposición tardía no resuelve un déficit
  previo. Las vencidas se excluyen y se señala que hay que confirmar o reprogramar.
- La primera necesidad muestra cantidad y fecha en Caracas. El detalle muestra
  incrementos adicionales en fechas posteriores, demanda acumulada y entradas
  hasta cada fecha. El total es el déficit máximo, no la suma repetida del déficit.
- “Cubierto con entradas previstas” es una proyección condicional, no existencia.
  Las existencias de cada presentación se mantienen separadas. La ampliación
  siguiente incorpora prefritos libres como apoyo a fritos, sin convertirlos
  físicamente en crudos. Bases/porciones de salsas no se suman como conversiones.
- Se puede abrir “Programar entrada” desde un ítem pendiente, con el ítem ya
  seleccionado. No crea automáticamente una expectativa ni toca un pedido.
- El helper es privado, invocador y sin acceso directo a roles de aplicación.
  Solo lo expone el reporte existente, que requiere rol admin o master.

No se modifican reglas comerciales, bloqueos manuales, consumo, saldos, conteos
ni notificaciones persistidas. No se bloquea aprobar, preparar o entregar.

Pruebas: `coverage-plan.test.mts` ejecuta la función y el reporte completos,
incluyendo más de 500 eventos (el límite visual no recorta el cálculo), llegadas
puntuales/tardías/vencidas, servicios fraccionarios, compromisos fuera del
horizonte y permisos. `coverage-plan-ui.test.mts` prueba cantidades, fechas,
mensajes, datos inválidos y la conexión con las dos vistas de Máster.

## Cobertura con prefritos libres (9 de diciembre)

Migración: `20261209153834_inventory_coverage_free_prefried_v1.sql`.

Corrige la planificación anterior, que omitía los prefritos aunque el consumo
automático ya podía utilizarlos. Reemplaza solamente el helper privado existente;
no añade tablas/columnas, no cambia reservas ni dispara movimientos de inventario.

- Reutiliza las parejas crudo/prefrito y proporciones de las recetas canónicas
  activas de un solo ingrediente. Si la relación es ambigua, no presume cobertura.
- Prefritos utilizables = existencia física menos compromisos directos `draft`
  y `active` y apartados de eventos. Protege también los pedidos sin fecha y los
  de la propia orden. Usa al menos el horizonte canónico de 10 días; en reportes
  más largos protege todo ese horizonte. No cuenta producción prefrita futura
  como prefritos existentes ni consume los comprometidos.
- Convierte servicios libres a UND enteras según receta. Recorre las necesidades
  por fecha: primero crudos y entradas que lleguen a tiempo, después ese único
  fondo de prefritos libres. Cada UND prefrita se asigna como máximo una vez a
  la proyección. Se excluyen ventas en crudo y apartados sin fuente de fritura.
- La elegibilidad se obtiene de la composición canónica real de las órdenes
  (incluye combos/eventos), `deduction_stage='kitchen'`, no del nombre comercial.
  El flujo pendiente ya excluye lo consumido; se conserva esa referencia.
- No se reconcilian saldos negativos antiguos con prefritos ni se reescribe su
  consumo. Cuando cocina prepara, el mecanismo idempotente existente determina
  y registra el consumo real; leer la proyección no descuenta ni reserva nada.
- Máster ve un recuadro compacto **Cobertura para fritos**: crudos, servicios
  prefritos libres y equivalencia UND. El detalle muestra existencia/compromisos
  prefritos y cuánto aporta a cada fecha. Bebidas y demás familias siguen con su
  propio saldo. No se necesitan módulos, tablas ni inventarios duplicados.

Comprobación de producción, 9 de diciembre 11:42 Caracas: mandocas 61 UND crudas
+ 4 servicios libres × 25 = 161 UND para 185 pendientes hoy: faltan 24 UND antes
de las 17:30, más 5 UND para el 11 de diciembre a las 08:00. Bombys: los 2 servicios
libres (50 UND) cubren la necesidad de hoy; quedan 5 UND por cubrir el 11 y otras
25 UND el 13. Son resultados del momento, no saldos fijados en código.

Validación: 94 pruebas de inventario, 203 de catálogo/ventas y compilación de
producción correctas. Se ejecutó la nueva función con datos reales y rollback
antes de aplicarla; después se verificaron los 83 saldos sin cambios, la función
de consumo y los disparadores de órdenes intactos. Pruebas cubren proporciones,
servicios fraccionarios, reservas propias/ajenas, fechas, reposiciones tardías,
ventas en crudo, combos, preparación/entrega y lecturas repetidas sin descuento.
