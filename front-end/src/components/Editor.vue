<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef } from "vue";

const collections = { art: "Kom’s artwork", club: "Orem Rehab art club" };
const password = ref("");
const csrf = ref(null);
const busy = ref(false);
const loading = ref(true);
const error = ref("");
const notice = ref("");
const works = ref([]);
const draft = ref(null);
const permission = ref(false);
const file = shallowRef(null);
const preview = ref("");
const heading = ref(null);
const confirmation = ref(null);
const page = ref(1);
const filter = ref("all");
const size = 8;
const filtered = computed(() => works.value.filter(work =>
  filter.value === "all" || work.collection === filter.value));
const pages = computed(() => Math.max(1, Math.ceil(filtered.value.length / size)));
const visible = computed(() => filtered.value.slice((page.value - 1) * size, page.value * size));

function clearDraft() {
  if (preview.value.startsWith("blob:")) URL.revokeObjectURL(preview.value);
  draft.value = null;
  preview.value = "";
  file.value = null;
  permission.value = false;
}

function resetSession() {
  csrf.value = null;
  password.value = "";
  works.value = [];
  filter.value = "all";
  page.value = 1;
  clearDraft();
}

async function api(path, method = "GET", data) {
  const headers = {};
  if (csrf.value && method !== "GET") headers["X-Gallery-Token"] = csrf.value;
  const isForm = data instanceof FormData;
  if (data && !isForm) headers["Content-Type"] = "application/json";
  const response = await fetch("/api/admin/" + path, {
    method, headers, body: isForm ? data : JSON.stringify(data), cache: "no-store"
  });
  if (response.status === 204) return;
  const result = await response.json().catch(() => ({}));
  if (response.status === 401) resetSession();
  if (!response.ok) throw new Error(result.error || "The request failed. Please try again.");
  return result;
}

async function focusHeading() {
  await nextTick();
  heading.value?.focus();
}

async function run(callback) {
  if (busy.value) return;
  busy.value = true;
  notice.value = "";
  error.value = "";
  try {
    await callback();
  } catch (cause) {
    error.value = cause instanceof TypeError ? "Couldn’t reach the gallery. Check your connection." : cause.message;
  } finally {
    busy.value = false;
    loading.value = false;
    if (error.value) {
      await nextTick();
      document.querySelector("[role=alert]")?.scrollIntoView({ block: "nearest" });
    }
  }
}

async function refresh() {
  works.value = await api("works");
  page.value = Math.min(page.value, pages.value);
}

function load() {
  run(async () => {
    resetSession();
    csrf.value = (await api("session")).csrf;
    if (csrf.value) await refresh();
  });
}

function login() {
  run(async () => {
    const value = password.value;
    password.value = "";
    csrf.value = (await api("login", "POST", { password: value })).csrf;
    await refresh();
    await focusHeading();
  });
}

function logout() {
  run(async () => {
    await api("logout", "POST");
    resetSession();
    await focusHeading();
  });
}

function edit(work) {
  clearDraft();
  error.value = "";
  notice.value = "";
  if (work) {
    draft.value = { ...work };
    preview.value = "/api/admin/media/" + work.id + "/full";
  } else {
    draft.value = { title: "", medium: "", alt: "", collection: filter.value === "club" ? "club" : "art" };
  }
  focusHeading();
}

function cancel() {
  clearDraft();
  error.value = "";
  focusHeading();
}

function choose(event) {
  if (preview.value.startsWith("blob:")) URL.revokeObjectURL(preview.value);
  preview.value = "";
  file.value = null;
  error.value = "";
  const selected = event.target.files[0];
  if (!selected) return;
  if (!["image/jpeg", "image/png", "image/webp"].includes(selected.type) ||
      !selected.size || selected.size > 16 * 1024 * 1024) {
    event.target.value = "";
    error.value = "Choose a JPEG, PNG or WebP image up to 16 MB.";
    return;
  }
  file.value = selected;
  preview.value = URL.createObjectURL(selected);
}

function submit(event) {
  const action = event.submitter?.value === "publish" ? "publish" : "save";
  if (!draft.value.id) {
    run(async () => {
      if (!file.value) throw new Error("Choose a photo first.");
      const form = new FormData();
      form.set("image", file.value, "upload");
      for (const key of ["title", "medium", "alt", "collection"]) form.set(key, draft.value[key]);
      const work = await api("works", "POST", form);
      edit(work);
      works.value.unshift(work);
      notice.value = "Saved privately. Review the image and details before publishing.";
    });
  } else change(action);
}

function change(action) {
  run(async () => {
    const { id, revision, collection, title, medium, alt } = draft.value;
    const result = await api("works/" + id, "PATCH", {
      action, revision, collection, title, medium, alt, permission: permission.value
    });
    const remaining = works.value.filter(work => work.id !== id);
    works.value = action === "delete" ? remaining : [result, ...remaining];
    clearDraft();
    page.value = 1;
    filter.value = "all";
    notice.value = {
      save: "Saved privately.", publish: "Published in " + collections[collection] + ".",
      hide: "Removed from the public gallery.", delete: "Image deleted."
    }[action];
    await focusHeading();
  });
}

function restore(event) {
  if (event.persisted) load();
}

onMounted(() => {
  window.addEventListener("pageshow", restore);
  load();
});
onBeforeUnmount(() => {
  window.removeEventListener("pageshow", restore);
  clearDraft();
});
</script>

<template>
  <p v-if="loading" role="status">Opening library…</p>
  <template v-else>
    <div class="toolbar">
      <h1 ref="heading" tabindex="-1">{{ !csrf ? "Artist sign in" : draft ? (draft.id ? "Edit artwork" : "Add artwork") : "Artwork library" }}</h1>
      <button v-if="csrf" type="button" class="text-link" :disabled="busy" @click="logout">Sign out</button>
    </div>
    <p v-if="error" class="alert" role="alert">{{ error }}</p>
    <p v-if="notice" class="notice" role="status">{{ notice }}</p>
    <form v-if="!csrf" class="signin" method="post" @submit.prevent="login">
      <label>Password
        <input v-model="password" name="password" type="password" autocomplete="current-password" maxlength="256" required>
      </label>
      <button class="primary" :disabled="busy">{{ busy ? "Signing in…" : "Sign in" }}</button>
    </form>
    <template v-else-if="!draft">
      <div class="toolbar filters">
        <button class="primary" type="button" :disabled="busy" @click="edit()">Add artwork <span aria-hidden="true">+</span></button>
        <label v-if="works.length">Collection
          <select v-model="filter" @change="page = 1">
            <option value="all">Both collections</option>
            <option v-for="(name, value) in collections" :key="value" :value="value">{{ name }}</option>
          </select>
        </label>
        <button v-if="error" class="text-link" @click="run(refresh)">Refresh library</button>
      </div>
      <p v-if="!visible.length && !error">{{ works.length ? "This collection is empty." : "No artwork yet." }}</p>
      <ul v-else class="library">
        <li v-for="item in visible" :key="item.id">
          <button type="button" :disabled="busy" @click="edit(item)">
            <img :src="'/api/admin/media/' + item.id + '/thumb'" loading="lazy" alt="">
            <strong>{{ item.title }}</strong>
            <span>{{ item.published ? "Published" : "Private draft" }} · {{ collections[item.collection] }}</span>
          </button>
        </li>
      </ul>
      <nav v-if="pages > 1" class="pages" aria-label="Artwork pages">
        <button v-if="page > 1" @click="page--; focusHeading()">← Previous</button>
        <span>{{ page }} of {{ pages }}</span>
        <button v-if="page < pages" @click="page++; focusHeading()">Next →</button>
      </nav>
    </template>
    <template v-else>
      <form class="entry" method="post" @submit.prevent="submit">
        <div>
          <label v-if="!draft.id" class="drop">
            <input type="file" accept="image/jpeg,image/png,image/webp" required aria-label="Choose a photo" :disabled="busy" @change="choose">
            <template v-if="preview">
              <img id="preview" :src="preview" alt="Selected photo">
              <span id="change">Change photo</span>
            </template>
            <span v-else class="choose">
              <img src="/assets/frame.svg" alt="" width="218" height="132">
              <strong>Choose a photo</strong>
              <span>JPEG, PNG or WebP · 16 MB max</span>
            </span>
          </label>
          <template v-else>
            <img class="review" :src="preview" :alt="draft.alt">
            <div class="toolbar photo-tools">
              <strong>{{ draft.published ? "Published" : "Private draft" }}</strong>
              <button v-if="draft.published" type="button" class="text-link" :disabled="busy" @click="change('hide')">Unpublish</button>
              <button v-else type="button" class="text-link remove" :disabled="busy" @click="confirmation.showModal()">Delete image</button>
            </div>
          </template>
        </div>
        <fieldset class="fields" :disabled="busy">
          <label>Collection
            <select v-model="draft.collection" name="collection" @change="permission = false">
              <option v-for="(name, value) in collections" :key="value" :value="value">{{ name }}</option>
            </select>
          </label>
          <label>Title<input v-model="draft.title" name="title" maxlength="100" required pattern=".*\S.*" @input="permission = false"></label>
          <label>Medium <small>(optional)</small><input v-model="draft.medium" name="medium" maxlength="80" @input="permission = false"></label>
          <label>Image description
            <textarea v-model="draft.alt" name="alt" required maxlength="400" rows="3" aria-describedby="description-note" @input="permission = false"></textarea>
          </label>
          <p id="description-note">Describe the image for visitors using screen readers.</p>
          <p v-if="draft.collection === 'club'" class="privacy">Use only cleared images. Leave out participants’ names and personal details.</p>
          <label v-if="draft.id" class="permit">
            <input v-model="permission" type="checkbox" name="permission">
            <span>I have permission to publish this image and its details, including permission from anyone shown.</span>
          </label>
          <button v-if="draft.id" class="primary" type="submit" value="publish" :disabled="!permission">
            {{ draft.published ? "Publish changes" : "Publish" }}
          </button>
          <button :class="draft.id ? 'text-link' : 'primary'" type="submit" value="save">
            {{ busy ? "Saving…" : draft.published ? "Unpublish and save as draft" : "Save private draft" }}
          </button>
          <button type="button" class="text-link" @click="cancel">{{ draft.id ? "Back to library" : "Cancel" }}</button>
        </fieldset>
      </form>
      <dialog ref="confirmation" aria-labelledby="delete-title">
        <h2 id="delete-title">Delete this image?</h2>
        <p>“{{ draft.title }}” and its details will be permanently deleted.</p>
        <div class="toolbar">
          <button type="button" class="text-link" autofocus @click="confirmation.close()">Cancel</button>
          <button type="button" class="primary danger" @click="confirmation.close(); change('delete')">Delete permanently</button>
        </div>
      </dialog>
    </template>
  </template>
</template>
