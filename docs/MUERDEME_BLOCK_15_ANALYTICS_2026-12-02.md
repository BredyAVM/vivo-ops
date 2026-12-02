# Indicadores de ventas por marca

Administración puede consultar **Análisis comercial → Ventas por marca** (`/app/admin/analisis/marcas`). También hay accesos desde Reportes y auditoría y desde Negocio → Marcas y Muérdeme. El bloque 15 no habilita ventas: la aceptación operativa completa y apertura siguen en el bloque 16.

## Qué muestra

- Facturación neta, pedidos y promedio del negocio, Vivo Frito y Muérdeme.
- Participación de cada marca en el total; delivery separado.
- Filtros de período, fecha programada o creación, canal y marca para el detalle.
- Resumen por canal, evolución diaria plegada, pedidos con acceso al detalle y CSV de toda la selección, independiente de la página visible.

Las tres tarjetas conservan el conjunto del período/canal para permitir comparar. El selector de marca cambia los desgloses, la lista y la exportación. No se cargan consultas al abrir la dashboard ni al entrar sin pulsar Consultar.

## Fuente y reglas

Se reutiliza `loadCommercialAnalysis`: misma selección de pedidos entregados, fecha Caracas y fallback de fecha programada a creación, neto comercial guardado sin impuesto, límites de consulta y saldos canónicos. No se sustituye la selección por el historial CRM ni por las metas VIVO: `commercial_vivo_order_facts` excluye deliberadamente Muérdeme y no es el total del negocio. Tampoco se modifica el tablero ejecutivo ni el análisis general existente.

El desglose lee `order_items` y su relación existente con `products`. Usa el discriminador comercial ya utilizado por comisiones Muérdeme (`notes` configuradas / `extra_fields.commercial_brand`). Sin asignación explícita, los productos existentes corresponden a VIVO. No depende de que la hamburguesa se llame de una forma particular ni del precio actual del catálogo.

El importe de cada partida utiliza el precio administrativo efectivo cuando existe; en su defecto el total guardado, o cantidad por precio unitario guardado si falta el total. El neto del pedido se prorratea por esos importes. Los centavos residuales se distribuyen por restos mayores para que marcas, delivery y sin desglose sumen exactamente el neto del negocio. Este reparto es analítico: no modifica facturas, descuentos concedidos, cobros ni comisiones.

Los extras y papas adjuntos y las bebidas incluidas en un combo permanecen dentro del precio de su partida Muérdeme. Las bebidas VIVO independientes se cuentan como VIVO. Delivery se identifica por el nombre guardado o SKU de delivery y se presenta como compartido, sin atribuirlo arbitrariamente a una marca.

Un pedido mixto aparece en cada marca con partidas de importe positivo y una sola vez en el total. Los conteos por marca no son sumables. Los regalos a cero no constituyen una compra de otra marca. El promedio por marca es su neto dividido entre los pedidos que contienen esas partidas, no el importe completo de la factura mixta.

Los pagos y pendientes siguen asociados a la factura completa. Se muestran plegados como cobranza del conjunto, con impuestos y saldo actual, nunca como supuestos pagos de una marca. No son ingresos cobrados durante el período ni utilidad. Las liquidaciones permanecen en su apartado existente.

Cuando faltan partidas o precios verificables, el neto del pedido se conserva en **Sin desglose verificable**. Productos sin relación o marcas desconocidas mantienen su parte en ese grupo. Nunca se convierten datos faltantes en ventas cero.

## Seguridad y carga

Página, lector y exportación requieren Administración. Se usan el cliente autenticado y las políticas actuales; no hay claves privilegiadas, tablas, columnas, migraciones ni escrituras nuevas. El desglose consulta lotes de 50 pedidos y páginas estables de 250 partidas, hasta 20.000 partidas, sin una consulta por pedido. Si una lectura falla o excede límites no se muestran totales parciales. El CSV reutiliza la protección contra fórmulas y se entrega con `private, no-store`.

## Verificación

- 19 pruebas nuevas: VIVO, Muérdeme, mixtos, descuentos, impuesto/cobranza separados, delivery, obsequios, precios administrativos, histórico sin total de línea, faltantes, duplicados, redondeos, filtros, paginación y permisos del CSV.
- 20 pruebas de alcance CRM/metas, 26 del tablero ejecutivo y 185 de marcas aprobadas.
- Prueba aislada de la página real a 390 y 1280 px: entrada sin lecturas, filtros por formulario, importes mixtos, detalle plegable, enlace CSV, estados vacío/error y ausencia de desbordamiento lateral. No crea pedidos ni usa credenciales de producción.
- Consulta autenticada de solo lectura en Supabase: acceso a las fuentes actuales; 175 pedidos entregados y 480 partidas desde creación del 25 de noviembre al momento de la verificación. Muérdeme mantiene `sales_enabled=false` y cero partidas reales. Se verificó una partida reciente con el esquema utilizado por el lector.
- Compilación de producción y revisión de estilo de los archivos nuevos aprobadas. La primera compilación no pudo descargar Google Fonts en el entorno restringido; la compilación con acceso a esas fuentes terminó correctamente.
- La comprobación global `tsc --noEmit`, que incluye todas las pruebas históricas, mantiene errores de tipos en pruebas ajenas a este bloque (por ejemplo, `registerHooks` en los tipos de Node). No reportó errores en `src/` ni en los archivos nuevos. El proyecto de tipos utilizado por la compilación de producción es `tsconfig.build.json` y pasó.

La prueba completa con sesiones reales de cada rol y apertura comercial no forma parte de este reporte; sigue pendiente en el bloque 16.
