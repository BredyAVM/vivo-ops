# Catálogo unificado para cargar pedidos

Implementado el 2 de diciembre de 2026 para Asesor, Counter, Máster y Administración. La marca sigue siendo una distinción interna; el operador busca productos por familia dentro del mismo pedido. Esta entrega es el bloque 14A, previo a indicadores y apertura comercial. No habilita las ventas de Muérdeme.

## Uso

1. Completar los datos de entrega que exige el módulo.
2. Buscar por nombre o tocar una familia: Hamburguesas, Fritos, Packs y combos, Prefritos, Bebidas, Salsas, Delivery u Otros. «Todos» permite consultar el conjunto. Crudos, papas y obsequios están en «Otros» y en el buscador, sin botones separados.
3. Elegir el producto. Los productos VIVO conservan cantidad, armado, favoritos del asesor y avisos existentes. Las hamburguesas abren su presentación, ingredientes y extras.
4. Revisar la configuración y añadirla. Cancelar no modifica el pedido; editar una hamburguesa conserva las otras configuraciones.

Las papas de 120 g añadidas dentro de una hamburguesa cuestan USD 1 y pertenecen a esa hamburguesa. Las papas seleccionadas en «Otros» o mediante el buscador se venden como una partida independiente a USD 2. Los precios se obtienen del menú aprobado, no del producto adaptador con precio cero.

## Auditoría y reutilización

Antes había tres búsquedas de catálogo VIVO y un selector adicional «Muérdeme · menú», con otra búsqueda y la acción «Consultar menú». El RPC del menú sí devolvía las papas solas; no se confirmó una ausencia en base de datos. La nueva presentación elimina esa separación de navegación.

- `OrderProductCatalog` unifica búsqueda, familias y presentación de resultados. Conserva los filtros de acceso de cada llamador, el orden de favoritos/recientes del asesor y las restricciones declaradas por Máster.
- `ProductConfigurationDialog` proporciona la misma ventana móvil/escritorio para hamburguesas y armados VIVO. Escape y Tab se mantienen en la ventana; Enter en un campo no envía accidentalmente la orden subyacente.
- Los motores de armado siguen separados: composición VIVO y cotización versionada de Muérdeme. No se convierte un Single Pack en receta de hamburguesa.
- Administración y Máster usan `MasterOpsOrderEditor`; Asesor y Counter reutilizan el mismo catálogo y ventana. La entrada antigua del dashboard abre el editor compartido para crear o editar pedidos no entregados. Su corrección de pagos entregados conserva el circuito anterior.
- Las familias son una proyección visual del grupo de inventario, tipo y nombre disponibles. No se cambia la familia almacenada, la identidad ni la naturaleza del producto. Counter utiliza tipo/nombre cuando su proyección no proporciona grupo de inventario.
- El índice ligero del menú se consulta al interactuar, no al montar el editor. Se recorren sus páginas sin truncar productos. Las recetas se consultan únicamente al seleccionar o editar; el fallo del índice no oculta el catálogo VIVO.
- Se retiró la búsqueda separada anterior; no hay dos selectores activos para el mismo menú.

No se crean tablas, columnas, productos, precios ni permisos. No se modifican órdenes, cobros, comisiones, CRM ni inventario. No se cargan ventas de prueba en producción.

## Verificación

- `npm run test:brands`: 185 pruebas aprobadas, incluidas cotizaciones, autorización, bloqueo de apertura, precios mixtos, conservación de configuración e inventario en PostgreSQL aislado.
- `npm run test:catalog-ui`: 20 pruebas aprobadas, incluidas 10 de agrupación, filtros compactos, carga diferida, búsqueda sin acentos, páginas, papas solas, selección, cancelación, edición, errores y ausencia de duplicados adaptadores.
- `npm run test:orders-workspace`: 32 aprobadas; repetición de pedidos, comisiones del editor y reglas CRM adicionales: 25 aprobadas.
- `npm run test:brand-scope`: 20 aprobadas; `npm run test:commissions`: 100 aprobadas. Algunas pruebas se comparten entre grupos; los resultados no se suman como pruebas únicas.
- Compilación de producción correcta. Revisión estática de los componentes sin errores; dos advertencias de dependencias de hooks preexistentes en los editores.
- Prueba de navegador aislada a 390 y 1280 px con los componentes compartidos reales y respuestas simuladas del menú aprobado: hamburguesa simple USD 5,99 + papas USD 1 + tocineta USD 1 = USD 7,99; papas independientes USD 2; bebida, edición, cancelación y Escape, sin desbordamiento horizontal ni errores de navegador.
- Capturas locales: `outputs/catalog-unified-20261202/`. Repetir con `CATALOG_BROWSER_PACKAGES` apuntando al directorio que contiene Playwright y `node --experimental-strip-types tests/brands/unified-catalog-browser.mjs`, después de compilar. La prueba no usa credenciales ni se conecta a Supabase.

La aceptación operativa autenticada por cada rol y la autorización para abrir ventas siguen en el bloque 16. El bloque 15 de indicadores continúa pendiente.
