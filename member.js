import { supabase } from './supabase.js';

// Card texts are set by the admin each year in the app (Settings > Scheme
// Year) and stored in scheme_settings. These defaults are used only if the
// server can't be reached.
let cardLabels = { title: 'Membership Card 2026-27', validTill: 'Dec 2027' };

async function loadCardLabels() {
    const { data, error } = await supabase
        .from('scheme_settings')
        .select('card_title, medical_valid_till')
        .eq('id', 1)
        .maybeSingle();
    if (error || !data) return;
    cardLabels = {
        title: data.card_title || cardLabels.title,
        validTill: data.medical_valid_till || cardLabels.validTill,
    };
}

const DEFAULT_PHOTO = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 70 70">' +
    '<rect width="70" height="70" fill="#e0e0e0"/>' +
    '<circle cx="35" cy="27" r="12" fill="#9e9e9e"/>' +
    '<path d="M13 62c2-13 11-19 22-19s20 6 22 19z" fill="#9e9e9e"/></svg>');

function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, c => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));
}


function customAlert(message, callback) {
    const modal = document.getElementById('customAlert');
    const messageEl = document.getElementById('customAlertMessage');
    const okBtn = document.getElementById('customAlertBtn');

    if (!modal || !messageEl || !okBtn) return;

    messageEl.textContent = message;
    modal.classList.remove('hidden');
    modal.classList.add('flex');

    const handleClick = () => {
        modal.classList.add('hidden');
        modal.classList.remove('flex');
        okBtn.removeEventListener('click', handleClick);
        if (callback) callback();
    };

    okBtn.addEventListener('click', handleClick);
}

// ---------------- State ----------------
const urlParams = new URLSearchParams(window.location.search);
const mode = urlParams.get('mode');            // 'new' or undefined
const civilIdFromUrl = urlParams.get('civilId');
let districts = [];
let areas = [];
let selectedPhotoFile = null;
// Keep photo URL only in memory/localStorage, not in the form
let currentPhotoUrl = null;
let memberCreatedAt = null; // ISO string when available
let formReadOnly = false; // track read-only state to avoid re-enabling controls

// Eligibility helpers for medical scheme
function isNewMember(createdAtIso) {
    if (!createdAtIso) return false;
    const created = new Date(createdAtIso).getTime();
    const now = Date.now();
    const oneYearMs = 250 * 24 * 60 * 60 * 1000;
    return (now - created) < oneYearMs;
}

function formatRemaining(createdAtIso) {
    if (!createdAtIso) return '';
    const created = new Date(createdAtIso).getTime();
    const oneYearMs = 250 * 24 * 60 * 60 * 1000;
    const target = new Date(created + oneYearMs);
    const remainingMs = Math.max(0, (created + oneYearMs) - Date.now());
    const days = Math.ceil(remainingMs / (24 * 60 * 60 * 1000));
    return `Medical available after ${target.toLocaleDateString()} (${days} days)`;
}


// ---------------- Helpers ----------------
function setField(id, value) {
    const el = document.getElementById(id);
    if (!el) return;
    if (el.type === 'checkbox') el.checked = !!value;
    else if (el.tagName === 'SELECT') {
        // Saved value not in the list (e.g. older records): add it so it
        // shows instead of a blank box. Area/district use numeric ids.
        const v = value == null ? '' : String(value);
        if (v && ![...el.options].some(o => o.value === v) && el.id !== 'area' && el.id !== 'district') {
            el.add(new Option(v, v));
        }
        el.value = v;
    }
    else if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') el.value = value ?? '';
}



function populateExistingMemberData(data) {
    if (!data) return;
    const map = {
        memberId: data.id,
        name: data.name,
        fatherName: data.father_name,
        familyName: data.family_name,
        civilId: data.civil_id,
        dob: (data.dob || '').split('T')[0] || data.dob,
        district: data.district_id,
        area: data.area_id,
        mobileNumber: data.mobile_number || data.mobile,
        bloodGroup: data.blood_group,
        gender: data.gender,
        medical: data.medical,
        localAddress: data.local_address,
        permanentAddress: data.permanent_address,
        pincode: data.pincode,
        lastUpdate: data.updated_at,
        nomineeName: data.nominee_name,
        nomineeRelationship: data.nominee_relation,
        nomineeContact: data.nominee_contact,
        membershipId: data.membership_id
    };
    Object.entries(map).forEach(([k, v]) => setField(k, v));
    currentPhotoUrl = data.photo_url || null;
    const avatar = document.getElementById('avatar');
    if (avatar && currentPhotoUrl) avatar.src = currentPhotoUrl;

    // Capture created_at if included in the view
    if (data.created_at) {
        memberCreatedAt = data.created_at;
    }

    const status = (data.status || '').toLowerCase();
    if (['a', 'approved'].includes(status)) {
        const btn = document.getElementById('downloadBtn');
        if (btn) {
            btn.classList.remove('hidden');
            btn.onclick = async (e) => {
                e.preventDefault();
                try {
                    await generateAndDownloadCardDirect();
                } catch (err) {
                    console.error('Direct download failed:', err);
                    customAlert(err && err.message ? err.message : 'Could not download ID card.');
                }
            };
        }
        // make form read-only when approved
        setReadOnlyState(true);
    } else {
        // ensure editable when not approved
        setReadOnlyState(false);
    }

    // Medical scheme status (requested through the popup after search;
    // it can't be changed on this form any more)
    const info = document.getElementById('medicalInfo');
    if (info) {
        const ms = (data.medical_status || '').toUpperCase();
        let text;
        if (data.medical === true || ms === 'A') text = 'Medical scheme: Active ✅';
        else if (ms === 'P') text = 'Medical scheme: renewal requested, waiting for approval ⏳';
        else if (['a', 'approved'].includes(status)) text = 'Medical scheme: not enrolled. Search again from the home page to renew.';
        else text = 'Medical scheme can be requested after your membership is approved.';
        info.textContent = text;
        info.classList.remove('hidden');
    }
}

function populateSelect(list, id, selected) {
    const sel = document.getElementById(id);
    if (!sel) return;
    sel.innerHTML = '<option value="">Select</option>';
    list.forEach(it => {
        const opt = document.createElement('option');
        opt.value = it.id;
        opt.textContent = it.name;
        if (selected && it.id === selected) opt.selected = true;
        sel.appendChild(opt);
    });
}

async function fetchDistricts(selected) {
    const { data, error } = await supabase.from('district').select('id,name').order('name');
    if (!error && data) districts = data;
    populateSelect(districts, 'district', selected);
}

async function fetchAreas(selected) {
    const { data, error } = await supabase.from('area').select('id,name').order('name');
    if (!error && data) areas = data;
    populateSelect(areas, 'area', selected);
}

async function detectFaceAndCrop(imageFile) {
    return new Promise((resolve) => {
        const reader = new FileReader();
        reader.onload = async (e) => {
            try {
                const img = new Image();
                img.onload = async () => {
                    // Load face detection model if not already loaded
                    await Promise.all([
                        faceapi.nets.tinyFaceDetector.loadFromUri('https://cdn.jsdelivr.net/npm/@vladmandic/face-api/model/'),
                        faceapi.nets.faceLandmark68Net.loadFromUri('https://cdn.jsdelivr.net/npm/@vladmandic/face-api/model/')
                    ]).catch(() => null);

                    try {
                        const detections = await faceapi.detectAllFaces(img, new faceapi.TinyFaceDetectorOptions()).withFaceLandmarks();

                        if (detections.length > 0) {
                            const detection = detections[0];
                            const box = detection.detection.box;

                            // Create canvas for cropped face
                            const canvas = document.createElement('canvas');
                            const ctx = canvas.getContext('2d');

                            // Set canvas size to square based on face detection
                            const padding = Math.max(box.width, box.height) * 0.3;
                            const size = Math.max(box.width, box.height) + padding * 2;
                            canvas.width = size;
                            canvas.height = size;

                            // Calculate centered position
                            const centerX = box.x + box.width / 2;
                            const centerY = box.y + box.height / 2;
                            const startX = centerX - size / 2;
                            const startY = centerY - size / 2;

                            // Draw cropped face
                            ctx.drawImage(img, startX, startY, size, size, 0, 0, size, size);

                            // Convert to blob and resolve
                            canvas.toBlob(blob => {
                                resolve(blob || imageFile);
                            }, 'image/jpeg', 0.95);
                        } else {
                            // No face detected, return original
                            resolve(imageFile);
                        }
                    } catch (err) {
                        console.warn('Face detection error:', err);
                        resolve(imageFile);
                    }
                };
                img.src = e.target.result;
            } catch (err) {
                console.warn('Image processing error:', err);
                resolve(imageFile);
            }
        };
        reader.readAsDataURL(imageFile);
    });
}

async function detectFaceInImage(imageUrl) {
    return new Promise((resolve) => {
        try {
            const img = new Image();
            img.crossOrigin = 'anonymous';
            img.onload = async () => {
                try {
                    // Load face detection model if not already loaded
                    await Promise.all([
                        faceapi.nets.tinyFaceDetector.loadFromUri('https://cdn.jsdelivr.net/npm/@vladmandic/face-api/model/'),
                        faceapi.nets.faceLandmark68Net.loadFromUri('https://cdn.jsdelivr.net/npm/@vladmandic/face-api/model/')
                    ]).catch(() => null);

                    const detections = await faceapi.detectAllFaces(img, new faceapi.TinyFaceDetectorOptions()).withFaceLandmarks();

                    if (detections.length > 0) {
                        const detection = detections[0];
                        const box = detection.detection.box;

                        // Calculate percentage position for objectPosition
                        const centerXPercent = ((box.x + box.width / 2) / img.width) * 100;
                        const centerYPercent = ((box.y + box.height / 2) / img.height) * 100;

                        resolve({
                            objectPosition: `${centerXPercent}% ${centerYPercent}%`
                        });
                    } else {
                        resolve(null);
                    }
                } catch (err) {
                    console.warn('Face detection error:', err);
                    resolve(null);
                }
            };
            img.onerror = () => resolve(null);
            img.src = imageUrl;
        } catch (err) {
            console.warn('Image loading error:', err);
            resolve(null);
        }
    });
}

// ---------------- Direct ID Card Download (Offscreen) ----------------
function showSnackbar(message) {
    const bar = document.getElementById('snackbar');
    if (!bar) return;
    bar.textContent = message;
    bar.classList.add('show');
    setTimeout(() => bar.classList.remove('show'), 2500);
}

// Shrink one-line texts (class "fit") until they fit their box, like the
// app's FittedBox: long names get smaller instead of being cut off.
function fitCardText(card) {
    card.querySelectorAll('.fit').forEach(el => {
        let size = parseFloat(getComputedStyle(el).fontSize);
        while (el.scrollWidth > el.clientWidth + 0.5 && size > 7) {
            size -= 0.5;
            el.style.fontSize = size + 'px';
        }
    });
}

function buildCardElement(memberData) {
    const wrapper = document.createElement('div');
    wrapper.style.position = 'fixed';
    wrapper.style.left = '-9999px';
    wrapper.style.top = '0';
    wrapper.style.width = '410px';
    wrapper.style.padding = '8px';
    wrapper.style.background = '#fff';
    wrapper.style.zIndex = '0';

    const card = document.createElement('div');
    card.style.position = 'relative';
    card.style.width = '400px';
    card.style.height = '210px';
    card.style.borderRadius = '14px';
    card.style.overflow = 'hidden';
    card.style.border = '1px solid #0a7700';

    card.style.margin = '16px'; // ✅ Space outside the border
    card.style.boxShadow = '0 6px 16px rgba(0, 0, 0, 0.25)';


    const bg = document.createElement('img');
    bg.src = memberData.gender && memberData.gender.toLowerCase() === 'female' ? 'Logo-bg-female.png' : 'Logo-bg (1).png';
    bg.style.position = 'absolute';
    bg.style.inset = '0';
    bg.style.width = '100%';
    bg.style.height = '100%';
    bg.style.objectFit = 'cover';
    bg.style.zIndex = '1';
    bg.crossOrigin = 'anonymous';

    // Same layout as the app's card (membership_card_generator.dart):
    // header inside the coloured band, six rows sharing the space below it,
    // photo + medical validity on the right, below the logo.
    const PHOTO_COL = 74;

    const content = document.createElement('div');
    content.style.position = 'absolute';
    content.style.inset = '0';
    content.style.zIndex = '5';
    content.style.fontFamily = 'Poppins, sans-serif';
    content.style.color = '#000';

    const header = document.createElement('div');
    Object.assign(header.style, {
        position: 'absolute', left: '14px', top: '4px', right: '110px',
        height: '48px', display: 'flex', flexDirection: 'column',
        justifyContent: 'center', color: '#fff', lineHeight: '1.2',
        whiteSpace: 'nowrap',
    });
    header.innerHTML =
        '<div style="font-weight:800;font-size:14px;">SALALAH - KMCC</div>' +
        '<div class="fit" style="font-weight:600;font-size:12px;overflow:hidden;">' +
        escapeHtml(cardLabels.title) + '</div>';

    const details = document.createElement('div');
    Object.assign(details.style, {
        position: 'absolute', left: '14px', top: '64px',
        right: (PHOTO_COL + 14) + 'px', bottom: '8px',
        display: 'flex', flexDirection: 'column',
        justifyContent: 'space-evenly',
    });

    function row(label, value, bold = false) {
        const r = document.createElement('div');
        Object.assign(r.style, {
            display: 'flex', alignItems: 'center', fontSize: '12.5px',
            lineHeight: '1.15', whiteSpace: 'nowrap',
        });

        const s1 = document.createElement('span');
        Object.assign(s1.style, {
            width: '72px', flex: '0 0 72px',
            fontWeight: bold ? '900' : '700',
        });
        s1.textContent = label;

        const colon = document.createElement('span');
        colon.style.fontWeight = bold ? '900' : '700';
        colon.style.marginRight = '10px';
        colon.textContent = ':';

        const s2 = document.createElement('span');
        s2.className = 'fit';
        Object.assign(s2.style, {
            flex: '1 1 auto', minWidth: '0', overflow: 'hidden',
            fontWeight: bold ? '900' : '400',
        });
        s2.textContent = value || '';

        r.appendChild(s1); r.appendChild(colon); r.appendChild(s2);
        return r;
    }

    const up = v => (v == null ? '' : String(v)).toUpperCase();
    details.appendChild(row('KMCC NO.', up(memberData.membership_id), true));
    details.appendChild(row('NAME', up(memberData.name)));
    details.appendChild(row('AREA', up(memberData.area_name)));
    details.appendChild(row('MOBILE', up(memberData.mobile_number || memberData.mobile)));
    details.appendChild(row('DISTRICT', up(memberData.district_name)));
    details.appendChild(row('BLOOD', up(memberData.blood_group)));

    const photoBox = document.createElement('div');
    Object.assign(photoBox.style, {
        position: 'absolute', right: '10px', bottom: '8px',
        width: PHOTO_COL + 'px', display: 'flex', flexDirection: 'column',
        alignItems: 'center',
    });

    const photo = document.createElement('img');
    Object.assign(photo.style, {
        width: '70px', height: '70px', borderRadius: '6px',
        border: '2px solid #eeeeee', boxSizing: 'border-box',
        objectFit: 'cover', objectPosition: 'center', display: 'block',
        background: '#e0e0e0',
    });
    photo.crossOrigin = 'anonymous';
    // Built-in silhouette when there is no photo: an image from another site
    // without CORS would "taint" the canvas and the card could not be saved.
    photo.src = memberData.photo_url || DEFAULT_PHOTO;
    photoBox.appendChild(photo);

    if (memberData.medical) {
        const medical = document.createElement('div');
        Object.assign(medical.style, {
            marginTop: '4px', fontSize: '9px', fontWeight: '700',
            lineHeight: '1.2', color: '#a5321e', textAlign: 'center',
            whiteSpace: 'nowrap',
        });
        // Date on its own line so it stays readable at full size
        medical.innerHTML = 'Medical: YES<br>Valid till<br>' +
            escapeHtml(cardLabels.validTill);
        photoBox.appendChild(medical);
    }

    content.appendChild(header);
    content.appendChild(details);
    content.appendChild(photoBox);

    card.appendChild(bg);
    card.appendChild(content);
    wrapper.appendChild(card);
    document.body.appendChild(wrapper);

    return { wrapper, card, photo, bg };
}

// iPhone / Android browser: the share sheet (Save Image, Photos, WhatsApp).
// Computer, or if sharing is not possible: a normal download.
// Returns false only when the user cancelled the share sheet.
async function deliverCardImage(blob, canvas, fileName) {
    if (blob && navigator.maxTouchPoints > 0 && navigator.canShare) {
        const file = new File([blob], fileName, { type: 'image/png' });
        if (navigator.canShare({ files: [file] })) {
            try {
                await navigator.share({ files: [file], title: 'KMCC Membership Card' });
                return true;
            } catch (e) {
                if (e && e.name === 'AbortError') return false;
                // NotAllowedError etc.: fall back to a download
            }
        }
    }
    const link = document.createElement('a');
    link.download = fileName;
    const url = blob ? URL.createObjectURL(blob) : canvas.toDataURL('image/png');
    link.href = url;
    document.body.appendChild(link);
    link.click();
    link.remove();
    if (blob) setTimeout(() => URL.revokeObjectURL(url), 30000);
    return true;
}

// The card must show the member's CURRENT status: "Medical: YES" only once
// their medical is approved this year. The copy saved in the browser at
// search time can be old (approved since, or reset for the new year), so
// the latest details are read from the server right before printing.
async function loadLatestMemberData() {
    const stored = JSON.parse(localStorage.getItem('memberData') || 'null');
    if (!stored) throw new Error('No member data');
    const civilId = stored.civil_id;
    const dob = (stored.dob || '').split('T')[0];
    const { data, error } = await supabase.rpc('member_portal_lookup', {
        p_civil_id: civilId, p_dob: dob,
    });
    if (error || !data || data.error) {
        throw new Error('Could not check your latest details. Please check your internet and try again.');
    }
    localStorage.setItem('memberData', JSON.stringify(data));
    return data;
}

async function generateAndDownloadCardDirect() {
    const memberData = await loadLatestMemberData();
    if ((memberData.status || '').toUpperCase() !== 'A') {
        throw new Error('The ID card is available once your membership is approved.');
    }
    // Medical line only for an approved medical (not a pending request)
    memberData.medical = memberData.medical === true;

    await loadCardLabels();
    const { wrapper, card, photo, bg } = buildCardElement(memberData);

    // Wait for background image to be ready
    await new Promise(res => {
        if (bg.complete) res();
        else {
            bg.onload = res;
            bg.onerror = res;
        }
    });

    // Wait for profile photo to be ready
    await new Promise(res => {
        if (photo.complete) res();
        else {
            photo.onload = res;
            photo.onerror = res;
        }
    });

    if (document.fonts && document.fonts.ready) await document.fonts.ready;
    // Two RAFs to ensure layout
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    fitCardText(card);

    // Render and download with high quality settings
    const canvas = await html2canvas(card, {
        scale: 4,
        useCORS: true,
        allowTaint: false, // a tainted canvas cannot be saved
        backgroundColor: null,
        logging: false,
        imageTimeout: 8000,
        windowWidth: card.offsetWidth * 4,
        windowHeight: card.offsetHeight * 4
    });

    const fileName = `KMCC_Card_${memberData.membership_id || memberData.id || 'member'}.png`;
    const blob = await new Promise(res =>
        canvas.toBlob ? canvas.toBlob(res, 'image/png') : res(null));

    // Cleanup
    wrapper.remove();

    const saved = await deliverCardImage(blob, canvas, fileName);
    if (!saved) return; // share sheet cancelled: stay on the page

    // Snackbar, then back home (only after the file was handed over, so the
    // download/share on iPhone isn't cut off by leaving the page)
    showSnackbar('Downloaded successfully');
    setTimeout(() => { window.location.href = 'index.html'; }, 2500);
}

async function saveMember() {
    const requiredIds = ['civilId', 'dob', 'name', 'fatherName', 'familyName', 'district', 'area', 'mobileNumber', 'bloodGroup', 'gender', 'localAddress', 'permanentAddress', 'pincode'];
    for (const id of requiredIds) {
        const el = document.getElementById(id);
        if (!el || !el.value) { customAlert('Please fill all required fields.'); return; }
    }

    // Check if photo is required
    if (!selectedPhotoFile && !currentPhotoUrl) {
        customAlert('Profile photo is required. Please upload a photo.');
        return;
    }

    // Check medical checkbox and validate nominee fields if checked
    const medicalEl = document.getElementById('medical');
    const medicalChecked = !!medicalEl?.checked;
    // Block saving medical=true when ineligible (mode=new or within 1 year)
    const ineligible = (mode === 'new') || isNewMember(memberCreatedAt);
    if (medicalChecked && ineligible && !medicalEl.disabled) {
        customAlert('Medical scheme is available only after 1 year from membership creation.');
        return;
    }
    if (medicalChecked) {
        const nomineeIds = ['nomineeName', 'nomineeContact', 'nomineeRelationship'];
        for (const id of nomineeIds) {
            const el = document.getElementById(id);
            if (!el || !el.value) {
                customAlert('Please fill all nominee details for medical insurance.');
                return;
            }
        }
    }

    const formData = {
        civil_id: civilIdFromUrl || document.getElementById('civilId').value,
        dob: document.getElementById('dob').value,
        name: document.getElementById('name').value,
        father_name: document.getElementById('fatherName')?.value || null,
        family_name: document.getElementById('familyName')?.value || null,
        district_id: parseInt(document.getElementById('district').value) || null,
        area_id: parseInt(document.getElementById('area').value) || null,
        mobile_number: document.getElementById('mobileNumber').value,
        blood_group: document.getElementById('bloodGroup')?.value || null,
        gender: document.getElementById('gender')?.value || null,
        local_address: document.getElementById('localAddress')?.value || null,
        permanent_address: document.getElementById('permanentAddress')?.value || null,
        pincode: document.getElementById('pincode')?.value || null,
        status: 'P', // pending on save
        last_update: new Date().toISOString(),
        nominee_name: document.getElementById('nomineeName')?.value || null,
        nominee_relation: document.getElementById('nomineeRelationship')?.value || null,
        nominee_contact: document.getElementById('nomineeContact')?.value || null
    };
console.log("Updating with:", formData.civil_id, formData.dob);
    if (selectedPhotoFile) {
        try {
            // New name per upload: the admin app and browsers cache photos by
            // URL, so overwriting the same file kept showing the old photo.
            const fileName = `member_${formData.civil_id}_${Date.now()}.jpg`;
            const { error } = await supabase.storage.from('profile').upload(fileName, selectedPhotoFile, { upsert: false });
            if (!error) {
                const { data } = supabase.storage.from('profile').getPublicUrl(fileName);
                currentPhotoUrl = data?.publicUrl || null;
            }
        } catch { customAlert('Photo upload failed.'); }
    }
    formData.photo_url = currentPhotoUrl || null;

    // ---- Secure path: database functions (member_portal_v2.sql) ----
    // Medical is never sent: it is only requested through the renewal popup
    // after approval. Existing members are identified by the civil ID + DOB
    // they searched with (the DOB field can't be changed here).
    const portalData = { ...formData };
    delete portalData.medical;
    delete portalData.status;
    delete portalData.last_update;
    delete portalData.civil_id;
    delete portalData.dob;

    const stored = JSON.parse(localStorage.getItem('memberData') || 'null');
    const lookupDob = mode === 'new' ? formData.dob : (stored?.dob || formData.dob);
    const rpcName = mode === 'new' ? 'member_portal_register' : 'member_portal_update';
    const rpc = await supabase.rpc(rpcName, {
        p_civil_id: formData.civil_id,
        p_dob: lookupDob,
        p_data: portalData
    });

    if (!rpc.error || rpc.error.code !== 'PGRST202') {
        if (rpc.error || !rpc.data || rpc.data.error) {
            console.error(rpcName, 'failed:', rpc.error);
            customAlert(rpc.data?.error || 'Save error. Please try again.');
            return;
        }
        localStorage.setItem('memberData', JSON.stringify(rpc.data));
        customAlert(
            mode === 'new' ? 'Submitted. Please contact your area admin for approval.' : 'Updated. Please contact your area admin for approval.',
            () => { window.location.href = 'index.html'; }
        );
        return;
    }

    // ---- Old path: only until member_portal_v2.sql has been run ----
    try {
        let db;
        if (mode === 'new') {
            db = await supabase.from('membership').insert([formData]).select('*').single();
        } else {
            db = await supabase.from('membership').update(formData)
                .eq('civil_id', formData.civil_id).eq('dob', formData.dob).select('*').single();
        }
        if (db.error) throw db.error;

        // Always fetch the latest data from the view to ensure consistency
        const { data: updatedData, error: viewError } = await supabase.from('member_with_area_district1')
            .select('*').eq('civil_id', formData.civil_id).eq('dob', formData.dob).maybeSingle();

        if (viewError) throw viewError;

        // Merge view row with base row to preserve fields like pincode
        const merged = { ...(updatedData || {}), ...(db.data || {}), pincode: formData.pincode };
        localStorage.setItem('memberData', JSON.stringify(merged));
        customAlert(
            mode === 'new' ? 'Submitted. Please contact your area admin for approval.' : 'Updated. Please contact your area admin for approval.',
            () => { window.location.href = 'index.html'; }
        );
    } catch (e) {
        customAlert('Save error.');
        console.error(e);
    }
}

// Add this helper to toggle readonly state for form fields
function setReadOnlyState(readonly) {
    const form = document.getElementById('edit-form');
    if (!form) return;
    formReadOnly = !!readonly;
    // Disable/enable inputs, selects, textareas
    form.querySelectorAll('input, select, textarea, button').forEach(el => {
        // keep Back buttons (type=button) usable by checking data-preserve attribute
        if (el.dataset && el.dataset.preserve === 'true') return;
        // Always keep Civil ID disabled; DOB too for existing members (it is
        // their login - an admin can correct it in the app)
        if (el.id === 'civilId') return;
        if (el.id === 'dob' && mode !== 'new') { el.disabled = true; return; }
        // Do not disable non-form navigation buttons that should remain active (e.g. downloadBtn outside form)
        el.disabled = !!readonly;
    });

    // Photo input and avatar
    const photoInput = document.getElementById('photoInput');
    if (photoInput) photoInput.disabled = !!readonly;
    const avatar = document.getElementById('avatar');
    if (avatar) avatar.style.pointerEvents = readonly ? 'none' : '';

    // Save button visibility
    const saveBtn = document.getElementById('saveBtn');
    if (saveBtn) saveBtn.style.display = readonly ? 'none' : '';

    // Also disable medical modal controls which are outside the form
    const medicalAgree = document.getElementById('medicalAgree');
    const medicalAcceptBtn = document.getElementById('medicalAcceptBtn');
    const medicalCancelBtn = document.getElementById('medicalCancelBtn');
    if (medicalAgree) medicalAgree.disabled = !!readonly;
    if (medicalAcceptBtn) medicalAcceptBtn.disabled = !!readonly;
    if (medicalCancelBtn) medicalCancelBtn.disabled = !!readonly;
}

// Configure medical checkbox visibility and messaging based on eligibility
function configureMedicalEligibilityUI(existingMedicalChecked) {
    const medical = document.getElementById('medical');
    const info = document.getElementById('medicalInfo');
    const nomineeSection = document.getElementById('nomineeSection');
    if (!medical) return;

    const ineligible = formReadOnly || (mode === 'new') || isNewMember(memberCreatedAt);

    if (ineligible) {
        medical.disabled = true;
        // If not already enrolled, keep unchecked and hide nominee
        if (!existingMedicalChecked) {
            medical.checked = false;
            if (nomineeSection) nomineeSection.classList.add('hidden');
        }
        if (info) {
            info.classList.remove('hidden');
            info.textContent = mode === 'new'
                ? 'അംഗത്വത്തിൽ നിന്ന് ഒരു വർഷത്തിനുശേഷം മെഡിക്കൽ യോഗ്യത നേടാം.'
                : formatRemaining(memberCreatedAt);
        }
    } else {
        medical.disabled = false;
        if (info) info.classList.add('hidden');
    }
}

// Setup real-time subscription for status changes
function setupRealtimeSubscription(civilId, dob) {
    if (!civilId || !dob) return;

    const subscription = supabase
        .channel('membership-changes')
        .on(
            'postgres_changes',
            {
                event: 'UPDATE',
                schema: 'public',
                table: 'membership',
                filter: `civil_id=eq.${civilId}`
            },
            async (payload) => {
                console.log('Status change detected:', payload);
                const newStatus = (payload.new.status || '').toLowerCase();

                // Re-fetch complete data from view
                const { data: updatedData } = await supabase
                    .from('member_with_area_district1')
                    .select('*')
                    .eq('civil_id', civilId)
                    .eq('dob', dob)
                    .maybeSingle();

                if (updatedData) {
                    localStorage.setItem('memberData', JSON.stringify(updatedData));

                    if (['a', 'approved'].includes(newStatus)) {
                        customAlert('Your membership has been approved!');
                        // Refresh the page to show download button
                        window.location.reload();
                    } else if (['r', 'rejected'].includes(newStatus)) {
                        customAlert('Your membership status has been updated to rejected.');
                        window.location.reload();
                    }
                }
            }
        )
        .subscribe();

    // Cleanup on page unload
    window.addEventListener('beforeunload', () => {
        subscription.unsubscribe();
    });
}

// ---------------- Initialization ----------------
async function initializePage() {
    await Promise.all([fetchDistricts(), fetchAreas()]);

    // Civil ID is always non-editable for both new and existing forms
    const civilIdInput = document.getElementById('civilId');
    if (civilIdInput) {
        civilIdInput.disabled = true;
    }

    if (mode === 'new') {
        const t = document.querySelector('h2'); if (t) t.textContent = 'New Member Registration';
        setField('civilId', civilIdFromUrl || '');
        // new member must be editable
        setReadOnlyState(false);
        // Block medical for new member creation
        memberCreatedAt = null;
        configureMedicalEligibilityUI(false);
    } else {
        const stored = localStorage.getItem('memberData');
        if (stored) {
            const memberData = JSON.parse(stored);
            populateExistingMemberData(memberData);
            // Setup realtime subscription for status updates
            setupRealtimeSubscription(memberData.civil_id, memberData.dob);
            // Fetch created_at from base table if not present in view
            if (!memberCreatedAt && memberData?.civil_id && memberData?.dob) {
                try {
                    const { data: baseRow } = await supabase
                        .from('membership')
                        .select('created_at, medical')
                        .eq('civil_id', memberData.civil_id)
                        .eq('dob', memberData.dob)
                        .maybeSingle();
                    if (baseRow) {
                        memberCreatedAt = baseRow.created_at || null;
                        configureMedicalEligibilityUI(!!(baseRow.medical || memberData.medical));
                    }
                } catch (e) {
                    console.warn('Could not fetch created_at:', e);
                }
            }
        }
    }
}

// ---------------- Events ----------------
document.addEventListener('DOMContentLoaded', () => {
    initializePage();
    document.getElementById('saveBtn')?.addEventListener('click', saveMember);
    const avatar = document.getElementById('avatar');
    const photoInput = document.getElementById('photoInput');
    if (avatar && photoInput) {
        avatar.addEventListener('click', () => photoInput.click());
        photoInput.addEventListener('change', e => {
            const f = e.target.files?.[0]; if (!f) return;
            selectedPhotoFile = f;
            const r = new FileReader();
            r.onload = ev => { avatar.src = ev.target.result; };
            r.readAsDataURL(f);
        });
    }
    const medical = document.getElementById('medical');
    const modal = document.getElementById('medicalModal');
    const agree = document.getElementById('medicalAgree');
    const acceptBtn = document.getElementById('medicalAcceptBtn');
    const cancelBtn = document.getElementById('medicalCancelBtn');
    const nomineeSection = document.getElementById('nomineeSection');
    function toggleNominee(show) {
        if (!nomineeSection) return;
        nomineeSection.classList.toggle('hidden', !show);
    }
    if (medical && modal) {
        medical.addEventListener('change', () => {
            // Prevent opening modal when ineligible
            if (medical.disabled) {
                const info = document.getElementById('medicalInfo');
                if (info) {
                    info.classList.remove('hidden');
                    info.textContent = mode === 'new'
                        ? 'Medical scheme can be enabled after approval and 1 year.'
                        : formatRemaining(memberCreatedAt);
                }
                // Revert any attempted toggle
                medical.checked = !!(medical.checked && !medical.disabled);
                return;
            }
            if (medical.checked) {
                if (agree) agree.checked = false;
                modal.classList.remove('hidden');
                modal.classList.add('flex');
            } else {
                toggleNominee(false);
            }
        });

        acceptBtn?.addEventListener('click', () => {
            if (!agree?.checked) { customAlert('Please agree first.'); return; }
            toggleNominee(true);
            modal.classList.add('hidden');
            modal.classList.remove('flex');
        });

        cancelBtn?.addEventListener('click', () => {
            medical.checked = false;
            toggleNominee(false);
            modal.classList.add('hidden');
            modal.classList.remove('flex');
        });
    }
});