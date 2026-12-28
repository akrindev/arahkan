# Stage 0 headless Gateway image: static musl binary on scratch.
# The binary is built and checksum-verified before this image is assembled
# in the isolated publish job; nothing is compiled here.
FROM scratch
ARG TARGETARCH
COPY ${TARGETARCH}/arahkan-daemon /usr/local/bin/arahkan-daemon
COPY ${TARGETARCH}/web /usr/local/bin/web
COPY ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
COPY LICENSE /LICENSE
ENV SSL_CERT_FILE=/etc/ssl/certs/ca-certificates.crt
USER 65532:65532
EXPOSE 8787
ENTRYPOINT ["/usr/local/bin/arahkan-daemon"]
CMD ["--headless", "--no-web-ui", "--config", "/etc/arahkan/arahkan.toml"]
