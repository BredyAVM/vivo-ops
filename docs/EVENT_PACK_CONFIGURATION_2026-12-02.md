# Configuración de paquetes en presupuestos de eventos

El formulario de eventos consulta la composición del catálogo únicamente al configurar un paquete. Se seleccionan las piezas y los adicionales por paquete; la cantidad del evento multiplica esa composición. No se establece una receta global para el Single Pack.

La salsa se valida como adicional y no completa el límite de piezas. Se rechazan contenidos incompletos, cantidades inválidas, productos ajenos al paquete y adicionales por encima de su máximo. Los productos configurables que contienen otros combos configurables requieren agregar sus piezas por separado: no se adivina una composición.

El servidor vuelve a consultar la configuración vigente y valida cada selección. El presupuesto guarda tanto la presentación comercial en `configured_components` como el desglose físico agregado en `components`. Las cantidades operativas son unidades de producto; no se multiplican por el tamaño de un servicio. El precio negociado, la moneda y las condiciones de comisión mantienen su contrato anterior.

Al convertir, la orden conserva una descripción de los paquetes y congela solo sus componentes físicos. La conversión consulta el mismo resolutor de inventario utilizado por la aprobación, sin realizar una salida física. Una composición inválida revierte la conversión completa y mantiene el presupuesto disponible. Los reintentos de presupuestos ya convertidos devuelven la orden existente antes de esta comprobación.

No se actualizan órdenes históricas ni presupuestos aceptados durante el despliegue. Los casos operativos corregidos con autorización se documentan fuera del repositorio público.

Validación: pruebas de composición y multiplicación, lectura compatible de presupuestos anteriores, importes USD/VES, comisión, reintentos, permisos, reversión de fallas y conversión de paquetes configurados/incompletos. Ensayo transaccional contra el resolutor real de inventario con datos sintéticos y reversión completa. Tipos, revisión estática y compilación de producción aprobados.
