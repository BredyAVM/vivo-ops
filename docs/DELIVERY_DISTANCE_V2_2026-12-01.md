# Delivery por distancia · versión 2

## Comportamiento
- Cinco opciones versionadas, con cuatro tramos fijos y un quinto por kilómetros completos de recorrido, admitiendo hasta dos decimales.
- La quinta opción abre «Distancia en km», calcula el total al escribir y admite Enter para agregar la línea. Cada pedido conserva un único viaje.
- El servidor valida distancia, canal y cantidad de servicios. La casilla de kilómetros también aparece en Administrador/Máster, Asesor, Counter, administrador antiguo y presupuestos de eventos.
- La cantidad facturable de la línea por km representa kilómetros, con unidad de precio USD/km. Las relaciones de delivery cuentan órdenes/viajes, no esta cantidad facturable.
- La presentación del detalle y WhatsApp identifica los kilómetros y el importe completo de la línea.
- El pago interno usa su propia tarifa de catálogo y se conserva al asignar, separado del precio cobrado al cliente. La distancia queda guardada en la evidencia de asignación interna.

## Preservación y activación
Los SKU nuevos son DEL_V2_1 a DEL_V2_5. Se conservan los siete productos anteriores, sus precios y tarifas internas, y todas las órdenes y líneas guardadas. Los selectores ocultan las opciones anteriores únicamente cuando están disponibles las cinco opciones nuevas activas; siguen pudiendo leer y editar las líneas históricas.

La migración 20261201164935 agrega validaciones y extiende la elegibilidad de zona 1. Una nueva bonificación CRM de zona 1 puede utilizar la tarifa interna vigente desde la activación; los pedidos anteriores y los costos ya guardados mantienen sus condiciones.

Los importes comerciales y pagos internos se configuran en la base de datos mediante una operación administrativa separada, con preparación inactiva y activación conjunta después del despliegue. Los datos de producción y las tarifas internas no se publican como archivos del repositorio.

## Validación
- 65 pruebas de precios, distancia, formatos, conservación de acuerdos, liquidación y deuda de delivery aprobadas.
- Ensayo en PostgreSQL con reversión completa: distancia decimal, costo interno automático, evidencia de distancia, rechazo de distancia inválida, tarifa fija multiplicada, doble delivery y canal pickup, conservación de tarifa guardada y permisos privados.
- Sin pedidos ni productos sintéticos persistentes.
- Compilación de producción y comprobación de tipos de la aplicación aprobadas. El primer intento de compilación necesitó acceso de red para las fuentes existentes.
- Mismos siete avisos de seguridad previos; ningún aviso nuevo atribuible a esta migración.

Los presupuestos de eventos conservan su total negociado: los kilómetros describen el servicio incluido y su costo operativo, sin sustituir automáticamente un precio de evento autorizado.
