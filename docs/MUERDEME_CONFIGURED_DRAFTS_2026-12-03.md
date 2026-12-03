# Conversión de borradores configurables de Muérdeme

Los borradores de asesor con hamburguesas configuradas, incluidas las
degustaciones, podían guardarse pero no convertirse. Había dos conflictos:

1. Se enviaba cada configuración al mecanismo de acuerdos de precio del
   catálogo convencional. Los adaptadores Muérdeme son internos e inactivos
   en ese catálogo y no generan esa evidencia.
2. La validación CRM del catálogo ordinario rechazaba el adaptador inactivo
   antes de que el validador de menú pudiera certificar su configuración.

La creación de asesor ahora omite la clave de acuerdo convencional únicamente
para las líneas configuradas que ya verificó en el servidor. La pantalla
también deja de enviar esa clave. Los productos VIVO y el delivery conservan
su evidencia, precio y tasa guardados.

La migración permite pasar la comprobación de actividad ordinaria solo a un
adaptador registrado de Muérdeme con configuración, sesión y sin vínculos CRM
ni premios VIVO. El validador obligatorio posterior comprueba menú, revisiones,
producto, precio, cantidad y preparación. La instalación exige que ese
validador esté activo. No se reactivan productos ni se conceden permisos.
Los cupos de degustación se reservan al crear la orden, dentro de la misma
transacción; guardar el borrador no consume cupo.

Verificación: `npm run test:configured-drafts`. Incluye reproducción del fallo
con la función CRM instalada, menú y campaña reales en PostgreSQL aislado,
configuración de pago y degustación, precios alterados, productos VIVO
inactivos, configuración ausente, límite de cinco cupos, cancelación,
reintentos y conservación de acuerdos de precio históricos.

También se ensayó la conversión completa de un borrador existente con el rol
del asesor, y su reintento devolvió la misma orden. Todo el ensayo, incluida
la modificación temporal de la función, terminó en `ROLLBACK`. La evidencia
de ese caso se conserva fuera del repositorio público.
