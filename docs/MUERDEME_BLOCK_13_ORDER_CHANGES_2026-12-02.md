# Modificaciones y repetición de pedidos de Muérdeme

El bloque 13 separa conservar una configuración ya vendida de realizar una compra nueva. Las ventas de Muérdeme continúan cerradas, sus 23 presentaciones siguen sin descuento de inventario y no se modificaron órdenes reales. La aceptación completa con operadores antes de la apertura corresponde al bloque 16.

## Funcionamiento

- **Corregir otro dato de la orden:** conserva la configuración, el precio USD y la preparación certificada de las hamburguesas que no se cambian, aunque el catálogo haya recibido una revisión posterior. La tasa sigue el circuito existente de la orden.
- **Cambiar una hamburguesa:** abre el configurador vigente. Si cambió el precio o la revisión, muestra el precio anterior y el actual antes de confirmar. Cancelar no altera la partida. Una opción retirada se informa; el operador puede restablecer expresamente las opciones de ese producto y elegir nuevamente.
- **Repetir pedido:** asesor, máster y administración recuperan las opciones con los precios actuales del menú Muérdeme, no con el precio cero del adaptador del catálogo general. No se copian certificados físicos, pagos, autoridades de descuentos ni comisiones anteriores. Las configuraciones que no pueden recuperarse se omiten con aviso explícito para volver a elegirlas.
- **Cocina:** un cambio de configuración, incluso retirar un ingrediente sin variar el precio, cuenta como modificación. Reutiliza el evento `order_modified` y sus destinatarios. Cocina recibe acción cuando el pedido está en preparación; también cuando está listo y cambió Muérdeme. No se reinician automáticamente estados ni tiempos.

Los permisos y estados autorizados de edición siguen vigentes. Este bloque no permite cambiar libremente precios, reescribir pedidos entregados, usar beneficios VIVO en Muérdeme ni habilitar ventas.

## Hallazgos corregidos

1. La repetición genérica filtraba los adaptadores inactivos o podía tomar su precio base, que no representa una hamburguesa configurada.
2. La revisión obligatoria contra el menú actual rechazaba configuraciones históricas sin cambios cuando se revisaba el catálogo.
3. Un combo que añadía una posición podía dejar una selección anterior sin esa posición y romper el editor.
4. La comparación para avisar cambios a cocina incluía nombre, cantidad y monto, pero no la configuración de Muérdeme.

## Integridad y alcance

Se reutilizan `muerdeme_menu_revisions`, `muerdeme_inventory_certificates` y el guardado atómico existente. No se crean tablas ni columnas. La migración `20261202151533_muerdeme_saved_order_configuration_v1.sql` agrega una función privada de lectura con permisos del usuario y adapta la vista previa y el guard comercial.

La conservación requiere un certificado inmutable del servidor, de la misma orden y configuración exacta. No basta un precio enviado por el navegador. Un certificado retirado de su partida en una transacción anterior no puede recuperar un precio viejo; solo puede volver a asociarse durante la misma transacción atómica que reemplaza sus filas. Se conserva la protección por usuario y orden, sin acceso anónimo ni de servicio a la función privada. La revisión de seguridad no reportó avisos asociados a esa función.

Los pedidos exclusivamente VIVO no cargan el menú de Muérdeme. La lectura para repetir se limita a los productos necesarios y reutiliza una consulta por producto distinto. No se tocaron tarifas, estímulos, pagos, metas ni el contenido del catálogo.

## Verificación

- 185 pruebas de marcas aprobadas, incluidas equivalencia de cotizaciones, precios históricos, rechazo de precios falsificados, certificados ajenos/retirados, reemplazo atómico y compatibilidad VIVO.
- 70 pruebas adicionales de repetición, comisiones del editor y cocina aprobadas.
- Compilación de producción y revisión de estilo de los archivos compartidos modificados aprobadas.
- Base real: ocho entradas, 23 recetas `untracked`, cero certificados y `sales_enabled=false`, sin órdenes de ensayo persistidas.

Sigue el bloque 14: revisar el alcance de Muérdeme y VIVO en metas y seguimiento CRM. La comprobación manual completa por roles permanece en el bloque 16.
