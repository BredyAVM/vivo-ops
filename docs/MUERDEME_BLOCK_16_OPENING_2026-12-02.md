# Apertura de ventas de Muérdeme

El 2 de diciembre de 2026 se habilitaron las ventas de Muérdeme, con autorización del propietario y después de la aceptación automatizada. Asesor, counter, máster y administración reciben las cinco hamburguesas y las papas del menú aprobado mediante el catálogo compartido.

## Operación

- Al cargar productos, usar **Hamburguesas** y configurar simple/doble, ingredientes, extras y papas. Las papas solas aparecen en **Otros** o al buscarlas por nombre.
- Papas de 120 g: USD 1 con la hamburguesa; USD 2 solas. Tocineta y queso adicionales: USD 1 cada uno. Retirar ingredientes no reduce el precio.
- Cocina conserva la presentación y las modificaciones por hamburguesa. Las bebidas y productos VIVO se agregan al mismo pedido.
- Muérdeme comienza sin consumo de inventario. Las bebidas y demás productos VIVO mantienen su consumo habitual.
- El estímulo de Muérdeme conserva USD 0,30 para la primera compra válida y USD 0,20 para las siguientes, una vez por pedido elegible entregado y cobrado, no por hamburguesa ni por extra. Los pedidos directos no generan automáticamente estímulo para un asesor. La comisión porcentual VIVO permanece separada.

Si un operador ya tenía el catálogo abierto antes de la habilitación, debe actualizar la pantalla o volver a consultar los productos.

## Cambio aplicado

Solo se cambió `app_private.commercial_brands.sales_enabled` de Muérdeme a `true`. No se crearon tablas, columnas, productos, pedidos, clientes ni pagos para abrir las ventas. No se modificaron precios, recetas, saldos ni políticas de comisión.

Los seis adaptadores internos conservan `is_active=false`, precio genérico cero y comisión porcentual cero. Esto impide su venta fuera del configurador; no significa que las hamburguesas estén deshabilitadas. Sus precios válidos proceden de la configuración certificada.

La política de estímulos conserva la revisión 1. Su campo histórico `status='draft'` no es el interruptor de ventas: el cálculo vigente toma la revisión certificada en el pedido. No se cambió ese campo ni se creó otra política.

## Verificación

| Capa | Resultado |
| --- | --- |
| Pruebas de marcas y pedidos | 186 pruebas aprobadas, incluyendo 41 ventas aisladas con todas las variantes reales y ambos extras. Precio guardado igual a la cotización; Muérdeme no descuenta stock y la bebida VIVO sí aparece en el consumo. |
| Regresión VIVO y módulos compartidos | 20 pruebas de alcance CRM/metas, 20 de catálogo, 51 de cocina, 100 de comisiones, 32 de órdenes y 19 de análisis aprobadas. |
| Protección de la apertura | 4 pruebas del generador: reversión predeterminada, actores válidos, cambio limitado al interruptor existente y comprobación de permisos/cotización/inventario. |
| Navegador aislado con menú habilitado | 390 y 1280 px: hamburguesa con papas y tocineta a USD 7,99, papas solas a USD 2, bebida VIVO, edición y cancelación; sin errores de página ni desbordamiento horizontal. |
| Base de producción | 164 comprobaciones de cotización y vista previa: 41 por cada uno de los cuatro roles. Se verificó el menú exacto, las 23 recetas sin inventario y la política 0,30/0,20. |
| Permisos negativos | Acceso al menú rechazado para usuario motorizado y sesión anónima. |
| Después de confirmar la apertura | Consultas independientes de solo lectura comprobaron `salesEnabled=true` y las seis entradas para cada rol. |
| Compilación | `npm run build` aprobado, incluyendo TypeScript de producción. |

Las ventas, entregas y liquidaciones de prueba se ejecutan en bases aisladas. La prueba visual utiliza respuestas controladas; no representa una compra real autenticada en producción. En producción se probaron los permisos, el catálogo, las cotizaciones y la preparación física con los comandos reales, sin crear ventas de prueba ni emitir notificaciones ficticias. El seguimiento de las primeras ventas reales permanece como comprobación operativa, no como un cambio pendiente de implementación.

## Reproducción y control

`scripts/open-muerdeme-sales-20261202.ts` genera SQL para una apertura única y autorizada. Recibe UUID de usuarios activos de los cuatro roles; no contiene credenciales ni se conecta por sí mismo. Por defecto revierte la transacción. Antes de confirmar compara el catálogo íntegro con el manifiesto aprobado y comprueba todas las cotizaciones bajo el rol `authenticated`. Si falla una condición, se revierte todo.

Primero se ejecutó y revirtió la apertura simulada; después se ejecutó con confirmación explícita. El resumen confirmado indicó cuatro roles, 164 comprobaciones, seis entradas vendibles, cero pedidos/pagos de prueba e inventario sin cambios. El generador rechaza repetir la apertura cuando la marca ya está habilitada.

Ejecutar `npm run test:muerdeme-opening` para las pruebas de apertura y de guardado de Counter con el menú real. La prueba visual admite `MUERDEME_OPEN_FIXTURE=1` y el directorio de Playwright en `CATALOG_BROWSER_PACKAGES`.

Ante un incidente confirmado, el operador autorizado puede cerrar nuevas ventas mediante el mismo campo existente (`sales_enabled=false` para `code='muerdeme'`). No debe desactivar adaptadores individualmente, borrar pedidos ni alterar pagos. Revisar los pedidos en curso antes de efectuar cambios adicionales.
