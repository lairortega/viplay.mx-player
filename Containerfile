FROM docker.io/library/nginx:alpine

RUN rm -f /etc/nginx/conf.d/default.conf
COPY nginx.conf /etc/nginx/conf.d/viplay-player.conf
COPY index.html styles.css player.js /usr/share/nginx/html/

EXPOSE 5174

