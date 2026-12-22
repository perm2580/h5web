FROM python:3.11-alpine

RUN apk add --no-cache nginx tini

COPY index.html /index.html
COPY web/ /web/
COPY game/ /game/
COPY app/server.py /app/server.py
RUN rm -f /etc/nginx/http.d/default.conf
COPY docker/nginx.conf /etc/nginx/http.d/default.conf
COPY docker/entrypoint.sh /entrypoint.sh
COPY data/*.json /app/defaults/
COPY VERSION /app/version
RUN chmod +x /entrypoint.sh

VOLUME /data
EXPOSE 80
ENTRYPOINT ["/sbin/tini", "--", "/entrypoint.sh"]
