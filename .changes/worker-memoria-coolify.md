---
impacto: nada_mudou
secao: corrigido
titulo: El worker recibe memoria suficiente para procesar turnos
---
Se duplica el límite de memoria del worker en la instalación de Coolify, de 512 MiB a 1024 MiB. Esto permite que Node.js complete turnos del agente que antes terminaban por agotar el heap.
