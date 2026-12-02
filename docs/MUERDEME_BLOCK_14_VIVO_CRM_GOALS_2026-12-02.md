# Alcance VIVO de metas y CRM

Implementado el 2 de diciembre de 2026. Las metas, la recurrencia y las jugadas actuales corresponden a VIVO; Muérdeme conserva sus estímulos propios y comparte la ficha del cliente, la orden y el cobro. No se habilitan ventas ni inventario de Muérdeme.

## Reglas operativas

- Una compra exclusivamente Muérdeme no suma facturación, cierres, clientes nuevos ni reactivación en VIVO. Las papas de Muérdeme tampoco.
- En una orden mixta cuenta una compra VIVO, por el valor de sus productos VIVO. Se utiliza la proporción de descuento que conserva la orden; no se recalcula con precios actuales. El delivery compartido y el impuesto no se atribuyen a VIVO en una orden mixta. Las órdenes exclusivamente VIVO conservan exactamente el cálculo anterior.
- Una bebida VIVO vendida aparte cuenta; una bebida incluida dentro del precio de un combo Muérdeme no se vuelve a contar como venta VIVO.
- El primer pedido VIVO se determina con compras VIVO, aunque el cliente haya comprado hamburguesas antes. La última compra, frecuencia, historial de productos y seguimiento de jugadas siguen el mismo criterio.
- Un obsequio VIVO junto a una hamburguesa sigue siendo un obsequio, no una compra pagada VIVO. Los beneficios sin compra mínima conservan esa condición.
- Para cumplir la compra mínima de una jugada VIVO no cuentan Muérdeme, el envío ni los beneficios bonificados. Se aplica en servidor y en los editores de Asesor y Máster.
- La cobranza de metas excluye órdenes exclusivamente Muérdeme. Si hay compra VIVO en una orden mixta, la cobranza exige pagar **toda la factura**, sin adjudicar arbitrariamente abonos parciales a una marca.
- No se cambia el asesor propietario, la clasificación del cliente, los pagos, el porcentaje de comisión, los estímulos ni las liquidaciones/publicaciones ya guardadas.

## Auditoría y reutilización

La fuente `commercial_order_facts` sumaba el importe completo de cada orden y alimentaba metas, perfiles comerciales, audiencias y reconocimientos. El seguimiento de jugadas tenía además la vista privada `crm_live_purchase_facts_v1`. El mínimo CRM sumaba productos pagados sin distinguir la marca. El descuento porcentual de comisiones ya estaba separado desde bloques anteriores y no se modificó.

No se crearon tablas ni columnas almacenadas. Se añadió **un campo calculado** `vivo_scope` a la vista compartida, conservando sus doce campos anteriores, sus registros y permisos. La proyección de lectura `commercial_vivo_order_facts` reutiliza esa fuente, sin copiar ventas ni clientes. Es `security_invoker`; no añade acceso anónimo. La clasificación de marca se calcula con la misma visibilidad que la fuente existente, para que los permisos sobre partidas operativas no conviertan hamburguesas ocultas en ventas VIVO. Los permisos históricos de la fuente compartida permanecen sin ampliar; su revisión general no pertenece a este bloque.

Consumidores adaptados: metas actuales e históricas, métricas/perfil CRM, filtros de productos comprados, seguimiento de jugadas y cálculo nuevo de reconocimientos. Las publicaciones y evidencias ya guardadas no se reescriben. La lectura general de cobranza permanece multimarca; solo sus tres entradas de metas aplican el filtro VIVO.

Migración: `supabase/migrations/20261202154034_muerdeme_vivo_crm_goal_scope_v1.sql`. Usa reemplazos acotados con comprobación de las definiciones auditadas; conserva firmas y autorizaciones. Los índices existentes sobre partidas por orden son suficientes.

## Verificación

- 20 pruebas de alcance CRM/metas, incluidos PostgreSQL con funciones instaladas, pedidos mixtos, descuentos, primera compra, regalos, permisos y cobro completo.
- 185 pruebas de marcas y 100 pruebas de comisiones aprobadas; 25 adicionales de editores, repetición, cupones y tarjeta de condiciones.
- Compilación de producción y revisión de estilo del código compartido aprobadas.
- En producción, los 35.534 hechos comerciales existentes conservaron el mismo contenido y total de USD 917.601,22: cero diferencias entre el alcance VIVO y la fuente anterior. No existen partidas Muérdeme vendidas; ventas continúan cerradas.
- Consultas autenticadas verificadas: metas del período y 6.803 perfiles CRM. Consulta mensual de hechos VIVO medida en unos 80 ms en servidor; no es una garantía de latencia futura. La auditoría de seguridad informa la nueva vista como descubrible por usuarios autenticados, conforme a su permiso de lectura y al alcance de la fuente existente; acceso anónimo denegado.
- Aceptación manual integral de los recorridos visuales permanece en el bloque 16.

## Siguiente entrega

Bloque 15: indicadores por marca y total del negocio, sin contar dos veces una orden mixta. Bloque 16: aceptación completa y apertura comercial únicamente con autorización expresa.
