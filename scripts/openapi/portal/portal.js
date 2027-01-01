// The portal loads only same-origin static assets and never sends API requests.
(async () => {
  const select = document.querySelector("#service");
  const status = document.querySelector("#status");
  const filter = document.querySelector("#endpoint-filter");
  const docs = document.querySelector("#swagger-ui");
  function filterOperations() {
    const query = filter.value.trim().toLowerCase();
    for (const block of docs.querySelectorAll(".opblock"))
      block.hidden = Boolean(query && !block.textContent.toLowerCase().includes(query));
    for (const section of docs.querySelectorAll(".opblock-tag-section")) {
      const blocks = [...section.querySelectorAll(".opblock")];
      section.hidden = Boolean(query && blocks.length && blocks.every((block) => block.hidden));
    }
  }
  filter.addEventListener("input", filterOperations);
  new MutationObserver(filterOperations).observe(docs, { childList: true, subtree: true });
  try {
    const response = await fetch("./services.json");
    if (!response.ok) throw new Error("Unable to load service list.");
    const services = await response.json();
    for (const service of services) {
      const option = document.createElement("option");
      option.value = service.id;
      option.textContent = service.title;
      select.append(option);
    }
    function render() {
      const service = services.find((item) => item.id === select.value);
      if (!service) return;
      const base = "./specs/" + service.id;
      for (const format of ["json", "yaml"]) {
        const link = document.querySelector("#" + format);
        link.href = base + "." + format;
        link.download = service.id + "." + format;
      }
      status.textContent = service.count
        ? ""
        : "No operations are available in this view. Question Maker authoring APIs are available in the local application reference.";
      if (window.ui) {
        window.ui.specActions.updateUrl(base + ".json");
        window.ui.specActions.download(base + ".json");
        return;
      }
      window.ui = SwaggerUIBundle({
        url: base + ".json",
        dom_id: "#swagger-ui",
        presets: [SwaggerUIBundle.presets.apis],
        layout: "BaseLayout",
        supportedSubmitMethods: [],
        tryItOutEnabled: false,
        persistAuthorization: false,
        validatorUrl: null,
        queryConfigEnabled: false,
        deepLinking: false,
      });
    }
    select.addEventListener("change", () => {
      filter.value = "";
      filterOperations();
      render();
    });
    render();
  } catch (error) {
    status.textContent = error.message;
  }
})();
