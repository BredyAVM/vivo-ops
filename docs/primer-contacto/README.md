# B2 · Primer contacto de un pedido

Candidato para publicación controlada sobre 4e03442. La activación requiere autorización. Solo las altas nuevas del asesor preguntan quién inició esta conversación. Máster y Mostrador registran cliente por convención operativa. No copiar este indicador a mensajes, formularios de pago ni evaluaciones.

## Instalación prevista

1. Verificar base de Git, despliegue y respaldo recuperable. Revisar `preflight.sql` en lectura. Requiere PostgreSQL 17, cero columnas ausentes, permisos de uso del esquema privado y ejecución del escritor, y ausencia de colisiones. Comparar firma y cuerpo del escritor con la referencia del ensayo 71d146289c48745a161b62ec31f92ffa. Si cambió, contrastar la diferencia y repetir la prueba afectada. No ampliar permisos ni ejecutar la cadena de migraciones.
2. Usar una única transacción con `BEGIN`, el contenido de `install.sql`, `advisor.sql` y `automatic.sql` en ese orden y `COMMIT`. Si falla cualquier paso, revertir la transacción. Los tres archivos son inseparables. No crean registros de negocio. Se agregan dos disparadores de inserción a pedidos. El cambio de estructura necesita un bloqueo breve, con límite de espera de 2 segundos. Elegir baja actividad y dejar de intentar si hay contención.
3. Revisar `postcheck.sql`. Debe devolver captura apagada, tres tablas protegidas, cero tablas expuestas, tres funciones de entrada restringidas y dos disparadores en pedidos. Comprobar que la API haya actualizado su catálogo. Desplegar la aplicación con `VIVO_FIRST_CONTACT=1` conservando Tareas. Con la base apagada el formulario sigue usando el flujo anterior. Verificar la versión que recibe el dominio y acceso por rol antes de activar.
4. Coordinar con asesores para evitar formularios en curso. Guardar borradores antes del cambio. Activar con `enable.sql` y volver a revisar `postcheck.sql`. Actualizar pestañas. Un alta desde un formulario anterior sin respuesta se rechaza y requiere recargar. No activar con un servidor anterior ni con la variable de aplicación apagada.
5. Revisar en lectura Asesor → Nuevo pedido y Ficha, Máster, Mostrador y Tareas. Confirmar las dos opciones sin respuesta inicial en Asesor, ausencia en los demás y continuidad de la operación. No generar ventas, contactos ni mensajes de prueba. Observar errores y tiempos de creación. Contrastar con datos agregados de la primera actividad ordinaria autorizada.

## Reversión y límites

Ejecutar `disable.sql` primero. Las capturas ya en curso terminan o revierten antes del apagado. Verificar `postcheck.sql` con captura apagada y recargar formularios. Un envío antiguo con respuesta explícita puede pedir recarga. Luego, si corresponde, restaurar la versión de aplicación anterior compatible. No borrar tablas ni registros. No ejecutar la instalación dos veces.

El registro de Ficha sin pedido es voluntario y solo del asesor titular. El enlace elige una conversación, nunca preselecciona la respuesta. Permite corregir antes de asociar, con motivo e historial. Para una compra mixta hay un único registro del pedido. La marca del vínculo solo identifica la conversación. Las líneas de producto determinan el alcance comercial de la compra.

En Máster el contacto se registra al crear la cabecera. Si falla un paso posterior, ese registro no acredita una venta. Para análisis contar solo pedidos válidos y separar declaraciones del asesor de asignaciones automáticas. Cotizaciones sin convertir, ediciones, históricos y ampliaciones de eventos quedan fuera de las altas nuevas.
