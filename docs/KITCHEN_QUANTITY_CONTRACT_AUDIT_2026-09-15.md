# Cocina: contrato de cantidades y auditoría

Fecha: 2026-09-15. Alcance: lectura y presentación de Cocina. No se modificaron órdenes, catálogo, inventario, permisos ni otros módulos.

## Evidencia de producción (solo lectura)

- Orden 2621, línea 12035: 3 Combo Sexy Mix Frito. Sin filas en `order_item_components`; notas `@sel` con totales 30/30/30/30/30 y 3 salsas. El motor de inventario resolvió esos mismos totales y registró seis salidas correctas al despachar. Cocina multiplicaba otra vez por 3.
- Orden 1828, línea 8909: 2 Single Pack. Notas antiguas 5/5 y 1 salsa por presentación, pero `order_item_components` contiene los totales 10/10 y 2 salsas. No es necesario inferir ni multiplicar las notas.
- Orden 2606, línea 11958: obsequio Single Pack de 6 piezas; composición guardada 6 empanadas y 1 salsa. Se conserva su identificación de jugada.
- La lectura real usando la proyección y adaptación de `kitchen/page.tsx` confirmó 20, 150 y 6 piezas respectivamente, sin advertencias para esas tres líneas.

## Regla de lectura

La prioridad coincide con `app_private.inventory_order_sale_diagnostics_v1`, inspeccionada en producción:

1. Composición completa guardada en `order_item_components`, cuando existe. Es una fuente cerrada: no se completa con ingredientes de la receta actual, aunque ahora sean obligatorios.
2. Totales de selección `@sel` si no hay composición guardada.
3. Solo si NO existe composición guardada, para componentes fijos obligatorios ausentes: receta por cantidad de presentaciones.

La receta actual puede producir una advertencia de revisión, pero no agregar, quitar ni reemplazar cantidades de una composición guardada. Los nombres guardados también se usan para reconocer las notas y contar las piezas, incluso si el ingrediente fue retirado o renombrado en el catálogo.

`@sel` no identifica por sí solo cantidades por presentación. Los nombres Single Pack, Combo y los textos de jugadas no deciden multiplicadores. `counts_toward_detail_limit` valida selecciones editables; no clasifica las piezas de combos fijos (la configuración de la 2621 tiene ese indicador apagado).

## Salvaguardas de Cocina

- Resultado calculado una sola vez en el servidor, compartido por tarjeta, contador e impresión; no se serializa el catálogo completo al teléfono.
- Los packs y combos no se agrupan entre filas distintas. Se conservan selecciones y notas «Para:» de cada una. Excepción de visualización autorizada el 2026-12-03: hamburguesas individuales certificadas con preparación idéntica, según el contrato de comandas al final de este documento.
- La indicación «iguales» y el detalle por presentación solo se muestran para composición fija confirmada o cuando los totales guardados corroboran íntegramente las notas antiguas por presentación.
- Totales conjuntos de packs configurables no prueban reparto idéntico, aunque sus cantidades sean divisibles. Se solicita confirmar el armado cuando ese reparto no está registrado.
- Discrepancias entre notas y composición, cantidades fuera del contrato, componentes desconocidos o anidados y datos insuficientes muestran revisión. El contador no presenta un total como confirmado y el ticket conserva la advertencia.
- Notas numéricas como «2 bolsas separadas» no se suman como comida; metadatos internos no se imprimen. No se redondean las cantidades seleccionadas.
- Esta vista no repara datos, sincroniza composiciones ni ejecuta descuentos de inventario.

## Verificación

- `npm run test:kitchen`: 26 pruebas, incluyendo casos reales, combinaciones antiguas/actuales, edición del Máster, obsequios, cantidades fraccionarias, notas y renderizado del JSX real de pantalla/ticket con servicios externos simulados.
- `npm run test:order-details`: 29 pruebas existentes, sin cambios en otros módulos.
- ESLint de los cuatro archivos de código/pruebas modificados: sin errores.
- TypeScript completo: 13 errores preexistentes en pruebas de Administración/Comisiones; comparación contra HEAD en memoria: los mismos 13, cero nuevos. No se corrigieron por estar fuera de alcance.
- Verificación visual en el dispositivo físico y despliegue de producción no certificados por estas pruebas.

## Límite pendiente

El pedido actual puede guardar una selección agregada sin una distribución individual por pack. Para exigir ese reparto en el origen se necesitaría autorización sobre el módulo creador/editor y un contrato explícito. Cocina no inventa esa información ni modifica esos módulos.

## Corrección por cambio de receta — 2026-11-02

Auditoría de la orden 3752 (horas de Caracas):

- 13:13: creada desde el borrador 979 con Rumba Mix Ajustado: 20 bombys, 24 cachitas, 12 mandocas y 20 tequeños, más 1 salsa. El borrador y los compromisos iniciales de inventario corroboran esta composición de 76 piezas.
- 13:25: el catálogo del producto 104 pasó de la revisión 6 a la 7 mientras el pedido estaba en preparación. La receta nueva incorporó empanadas y quitó mandocas, además de cambiar cantidades.
- 13:35: se reemplazó la línea por el Rumba Mix normal (producto 67), motivo «rumba sale completo». La salida real de inventario fue de 76 piezas y 1 salsa.

La prueba histórica es una reconstrucción con esas evidencias: la línea original ya había sido reemplazada. La vista anterior podía mezclar sus componentes guardados con ingredientes obligatorios nuevos, duplicar notas de ingredientes retirados y excluirlos del contador.

La corrección queda limitada a `src/lib/kitchen/order-presentation.ts`, sus pruebas y este contrato. No modifica inventario, catálogo, pedidos ni otros módulos. Incluso un snapshot incompleto o inválido solicita revisión sin rellenarse con la receta vigente.

Pruebas de Cocina ampliadas a 32: caso 3752, ingredientes añadidos/retirados/renombrados, varias presentaciones, snapshots inválidos y renderizado de pantalla/ticket. Primero se comprobó que los nuevos casos fallaban con la implementación anterior; después pasaron con la corrección. Se conservan las regresiones de las órdenes 1828 y 2621.

## Comandas de hamburguesas — 2026-12-03

Alcance: presentación de Cocina, pantalla e impresión. No cambia pedidos, cantidades de venta, catálogo, inventario, ETA, acciones de Máster ni otros módulos.

- Mostrar cantidad × nombre de la hamburguesa (Oklahoma, Big Tasty, Muérdeme, etc.), sin anteponer la marca Muérdeme. Debajo: presentación y acompañante guardados; SIN y EXTRA separados y siempre visibles. No existe botón «Ver ingredientes».
- Solo una línea individual de cantidad 1, con quote y snapshot de preparación válidos, puede incorporarse al formato agrupado. La cantidad del grupo es el número de líneas guardadas: diez hamburguesas iguales se ven como 10 ×, sin multiplicar de nuevo su composición.
- Agrupar dentro de una misma orden únicamente si coinciden producto, selección completa, revisiones guardadas de menú/receta, composición operativa, notas, nombre original y jugada. La identidad del certificado no impide agrupar preparaciones iguales, pero se conservan todos los identificadores de línea en la proyección. Nunca se escribe el grupo al pedido ni se usa para descontar inventario.
- Las diferencias de tamaño, papas, extras, ingredientes retirados, observaciones «Para:», campaña o jugada mantienen grupos distintos. La edición de Máster recalcula la proyección al refrescar la orden con el flujo existente.
- Cantidades de extras se indican por hamburguesa y, en grupos, también en total. Las papas se indican por hamburguesa. Una doble sigue siendo una hamburguesa, no dos.
- El resumen de órdenes compuestas íntegramente por estas hamburguesas distingue hamburguesas y porciones de papas; no las mezcla en un contador de piezas. Órdenes mixtas mantienen el contador anterior.
- Los nombres y cambios se leen del snapshot guardado, nunca se reconstruyen desde el catálogo vigente. La limpieza textual de «Extra de… · Extra», «Doble · 2 × … g» o cantidades de lonjas no altera la identidad usada para agrupar ni la composición.
- Combos con posiciones internas, packs, datos incompletos, cantidades externas distintas de 1 y advertencias mantienen el desglose/revisión anterior. No se presume que un combo sean varias hamburguesas iguales.
- Pruebas: menú real aprobado (cinco hamburguesas), diez iguales, 6/2/2, diferencias de acompañantes/cambios/notas/jugadas, actualización de Máster, receta histórica, certificados diferentes, advertencias y órdenes mixtas. Renderizado del JSX real valida pantalla e impresión y ausencia del botón de ingredientes. Se conservan las regresiones 1828, 2621, 3752 y 3913.

Verificación local: 61 pruebas de Cocina y 21 de configuración/consumo (82 correctas); ESLint y `git diff --check` sin errores. JSX real inspeccionado en navegador local aislado a 320, 390 y 1280 px, sin peticiones a producción ni creación de órdenes. TypeScript completo tiene 135 diagnósticos del entorno/repositorio anterior; comparación contra HEAD en memoria: los mismos 135, cero introducidos. La prueba local no certifica el despliegue ni sustituye una revisión en el teléfono físico.
