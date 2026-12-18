// Realtime Database security rules (source). Keep every access decision here;
// tests in tests/rules prove the behaviour. Run `node rules/build.js` to regenerate the JSON.

// ---- reusable conditions (strings) ----
const signedIn = "auth != null";
const verified = "auth != null && auth.token.email_verified === true";
const isAdmin = "(auth != null && root.child('platformAdmins/' + auth.uid).val() === true)";
// The platform admin may REMOVE identity-linking rows (cleanup) but never create or change them: otherwise an admin account could
// pair itself with a staff member and read that member's customer appointments (see docs/SECURITY.md).
const isAdminRemoval = "(auth != null && root.child('platformAdmins/' + auth.uid).val() === true && newData.val() === null)";
const isOwnerOf = (bid) => `(auth != null && root.child('businessMembers/' + ${bid} + '/' + auth.uid + '/role').val() === 'owner')`;
// NOTE: `root` is the database BEFORE the write; `newData.parent()...` is the state AFTER the write.
// Pre-write state is used for authority (isAdmin/isOwnerOf: nobody can grant themselves a role in the
// same update). Post-write state is used to check that sibling paths of one atomic update agree.
const post = (depth, path) => 'newData' + '.parent()'.repeat(depth) + `.child(${path})`;
const isStaffOf = (bid, sid) => `(auth != null && root.child('businessMembers/' + ${bid} + '/' + auth.uid + '/role').val() === 'staff'` +
    ` && root.child('businessMembers/' + ${bid} + '/' + auth.uid + '/staffId').val() === ${sid})`;
const isMemberOf = (bid) => `(auth != null && root.child('businessMembers/' + ${bid} + '/' + auth.uid + '/role').val() !== null)`;
const statusOf = (bid) => `root.child('businessStatus/' + ${bid}).val()`;            // pre-write
const profileOwner = (bid) => `root.child('businesses/' + ${bid} + '/profile/ownerUid').val()`; // pre-write
const PHONE = "/^[0-9+() -]{7,20}$/";
const CATEGORIES = ['berber', 'kuafor', 'guzellik-merkezi', 'tirnak', 'masaj', 'diger'];

const TIME = "/^([01][0-9]|2[0-3]):[0-5][0-9]$/";          // 00:00 - 23:59
const TIME_END = "/^(([01][0-9]|2[0-3]):[0-5][0-9]|24:00)$/";   // ... or 24:00 (end of day)
const TIME_KEY = "/^(([01][0-9]|2[0-3])[0-5][0-9]|2400)$/"; // booking keys like 0930
const DATE = "/^20[0-9]{2}(0[1-9]|1[0-2])(0[1-9]|[12][0-9]|3[01])$/";
// a staff member may manage their own hours/time off only when the owner granted canEditHours
const isStaffSelf = (bid, sid) => `(auth != null && root.child('businessMembers/' + ${bid} + '/' + auth.uid + '/role').val() === 'staff'` +
    ` && root.child('businessMembers/' + ${bid} + '/' + auth.uid + '/staffId').val() === ${sid}` +
    ` && root.child('businessMembers/' + ${bid} + '/' + auth.uid + '/canEditHours').val() === true)`;
// A staff invitation `staffInvites/{bid}/{staffId}` = { email, createdAt, expiresAt } (pre-write state). Only the account whose
// VERIFIED e-mail equals the invited address can claim it, and only while it is alive and the staff record is still unpaired.
const inviteFor = (bid, sid) => `(${verified}` +
    ` && root.child('staffInvites/' + ${bid} + '/' + ${sid} + '/email').val() === auth.token.email.toLowerCase()` +
    ` && root.child('staffInvites/' + ${bid} + '/' + ${sid} + '/expiresAt').val() > now` +
    ` && !root.child('staffAccounts/' + ${bid} + '/' + ${sid}).exists()` +
    ` && ${statusOf(bid)} === 'approved')`;
const str = (min, max) => `newData.isString() && newData.val().length >= ${min} && newData.val().length <= ${max}`;
// Free text shown to other people. Markup, link-like text and control characters are refused (the UI uses textContent, so this is defence in depth).
// NOTE: the rules engine only handles ASCII in character classes reliably (non-ASCII ranges are mis-parsed), so invisible Unicode
// (zero-width / right-to-left marks) cannot be matched here; see docs/SECURITY.md. Control characters are written as literal characters on purpose.
const CH = (n) => String.fromCharCode(n);
const NOT_LINE = '^[^<>' + CH(0) + '-' + CH(31) + CH(127) + ']*$';                                   // single line: no control characters at all
const NOT_TEXT = '^[^<>' + CH(0) + '-' + CH(8) + CH(11) + CH(12) + CH(14) + '-' + CH(31) + CH(127) + ']*$';   // multi-line: tab, LF and CR allowed
const noLink = "!newData.val().contains('://')";
const line = (min, max) => str(min, max) + ` && newData.val().matches(/${NOT_LINE}/) && ${noLink}`;
const text = (min, max) => str(min, max) + ` && newData.val().matches(/${NOT_TEXT}/) && ${noLink}`;

// Opening hours of one weekday: either { closed: true } or { open, close, breaks?: { b0..b3: { from, to } } }
const dayShape = () => ({
    '.validate': "$wd.matches(/^[0-6]$/) && (newData.child('closed').val() === true" +
        " ? (!newData.hasChild('open') && !newData.hasChild('close') && !newData.hasChild('breaks'))" +
        " : (newData.hasChildren(['open', 'close']) && newData.child('open').val() < newData.child('close').val()" +
        // every existing break must stay inside the (possibly just changed) opening hours
        ['b0', 'b1', 'b2', 'b3'].map(k => ` && (!newData.child('breaks/${k}').exists() || (newData.child('breaks/${k}/from').val() >= newData.child('open').val()` +
            ` && newData.child('breaks/${k}/to').val() <= newData.child('close').val()))`).join('') + '))',
    closed: { '.validate': 'newData.val() === true' },
    open: { '.validate': `newData.isString() && newData.val().matches(${TIME})` },
    close: { '.validate': `newData.isString() && newData.val().matches(${TIME_END})` },
    breaks: {
        '$brk': {
            '.validate': "$brk.matches(/^b[0-3]$/) && newData.hasChildren(['from', 'to'])" +
                " && newData.child('from').val() < newData.child('to').val()" +
                " && newData.child('from').val() >= newData.parent().parent().child('open').val()" +
                " && newData.child('to').val() <= newData.parent().parent().child('close').val()",
            from: { '.validate': `newData.isString() && newData.val().matches(${TIME})` },
            to: { '.validate': `newData.isString() && newData.val().matches(${TIME_END})` },
            '$other': { '.validate': false }
        }
    },
    '$other': { '.validate': false }
});

// `keys` = { staffKeys, serviceKeys }: regex sources for the ids NEW staff / service records may use (see public/js/limits.js)
module.exports = (keys) => ({
    '.read': false,
    '.write': false,

    ...require('./booking')({ isAdmin, isOwnerOf, isStaffOf, statusOf, verified, DATE, TIME_KEY, MAX_CELLS: 16, line }),

    // ---------- platform administrators (added by hand in the Firebase console) ----------
    platformAdmins: {
        '$uid': { '.read': 'auth != null && auth.uid === $uid', '.write': false }
    },

    // ---------- user profiles ----------
    users: {
        '$uid': {
            '.read': 'auth != null && auth.uid === $uid',
            '.write': 'auth != null && auth.uid === $uid',
            '.validate': "newData.hasChildren(['displayName', 'createdAt'])",
            displayName: { '.validate': line(1, 60) },
            phone: { '.validate': `newData.isString() && newData.val().matches(${PHONE})` },
            createdAt: { '.validate': 'newData.isNumber()' },
            '$other': { '.validate': false }
        }
    },

    // ---------- unique business URLs: slugs/{slug} = bid (public single reads, no listing) ----------
    slugs: {
        '$slug': {
            '.read': true,
            '.write': `${isAdminRemoval} || (${verified} && !data.exists()` +
                ` && newData.isString()` +
                ` && ${post(2, "'businesses/' + newData.val() + '/profile/slug'")}.val() === $slug` +
                ` && ${post(2, "'businesses/' + newData.val() + '/profile/ownerUid'")}.val() === auth.uid)`,
            '.validate': 'newData.isString()'
        }
    },

    // ---------- approval state: only the platform admin may change it ----------
    businessStatus: {
        '.read': isAdmin, // the platform admin lists all applications
        '$bid': {
            '.read': `${isAdmin} || ${isOwnerOf('$bid')}`,
            // creation as "pending" by the owner (same atomic update that creates the profile)
            '.write': `${isAdmin} || (${verified} && !data.exists() && newData.val() === 'pending'` +
                ` && ${post(2, "'businesses/' + $bid + '/profile/ownerUid'")}.val() === auth.uid` +
                // anti-spam: the registration must claim one of the owner's 3 business quota slots
                ` && (${['q0', 'q1', 'q2'].map(k => `${post(2, "'businessQuota/' + auth.uid + '/" + k + "'")}.val() === $bid`).join(' || ')}))`,
            '.validate': "newData.val() === 'pending' || newData.val() === 'approved' || newData.val() === 'suspended'"
        }
    },

    // ---------- membership (who may act inside which business) ----------
    businessMembers: {
        '$bid': {
            '.read': `${isAdmin} || ${isOwnerOf('$bid')}`,
            '$uid': {
                '.read': 'auth != null && auth.uid === $uid',
                '.write': `${isAdminRemoval}` +
                    // the owner manages members, but can never remove the owner row
                    ` || (${isOwnerOf('$bid')} && !(newData.val() === null && $uid === ${profileOwner('$bid')}))` +
                    // first owner row, written together with the new business
                    ` || (${verified} && auth.uid === $uid && !data.exists()` +
                    ` && newData.child('role').val() === 'owner'` +
                    ` && ${post(3, "'businesses/' + $bid + '/profile/ownerUid'")}.val() === auth.uid` +
                    ` && ${post(3, "'businessStatus/' + $bid")}.val() === 'pending')` +
                    // staff claims their own invitation: a plain staff row (never canEditHours), together with the pairing
                    ` || (auth != null && auth.uid === $uid && !data.exists() && newData.child('role').val() === 'staff'` +
                    ` && !newData.hasChild('canEditHours') && newData.child('staffId').isString()` +
                    ` && ${inviteFor('$bid', "newData.child('staffId').val()")}` +
                    ` && ${post(3, "'staffAccounts/' + $bid + '/' + newData.child('staffId').val()")}.val() === auth.uid)`,
                '.validate': "newData.hasChildren(['role'])" +
                    ` && (newData.child('role').val() !== 'owner' || $uid === ${post(3, "'businesses/' + $bid + '/profile/ownerUid'")}.val())` +
                    " && (newData.child('role').val() !== 'staff' || (newData.child('staffId').isString()" +
                    ` && ${post(3, "'staffAccounts/' + $bid + '/' + newData.child('staffId').val()")}.val() === $uid))`,
                role: { '.validate': "newData.val() === 'owner' || newData.val() === 'staff'" },
                staffId: { '.validate': str(1, 40) },
                canEditHours: { '.validate': 'newData.isBoolean()' },
                '$other': { '.validate': false }
            }
        }
    },

    // ---------- staff pairing (Phase 8) ----------
    // staffAccounts/{bid}/{staffId} = uid of the paired account. Private: the public staff list never exposes uids.
    staffAccounts: {
        '$bid': {
            '.read': `${isAdmin} || ${isOwnerOf('$bid')}`,
            '$sid': {
                '.read': 'auth != null && data.val() === auth.uid',
                '.write': `${isAdminRemoval} || (${isOwnerOf('$bid')} && newData.val() === null)` +
                    // claim: the invited, verified account pairs itself and consumes the invitation in the same update
                    ` || (auth != null && !data.exists() && newData.val() === auth.uid && ${inviteFor('$bid', '$sid')}` +
                    ` && !${post(3, "'staffInvites/' + $bid + '/' + $sid")}.exists()` +
                    ` && ${post(3, "'businesses/' + $bid + '/staff/' + $sid")}.exists())`,
                '.validate': 'newData.isString() && newData.val().length <= 128'
            }
        }
    },

    // staffInvites/{bid}/{staffId} = { email, createdAt, expiresAt }: one open invitation per staff member.
    // The owner lists them; the invited account can read only its own (matching verified e-mail).
    staffInvites: {
        '$bid': {
            '.read': `${isAdmin} || ${isOwnerOf('$bid')}`,
            '$sid': {
                '.read': `${verified} && data.child('email').val() === auth.token.email.toLowerCase()`,
                '.write': `(${isOwnerOf('$bid')} && (newData.val() === null || (!root.child('staffAccounts/' + $bid + '/' + $sid).exists()` +
                    ` && newData.parent().parent().parent().child('businesses/' + $bid + '/staff/' + $sid).exists())))` +
                    // the invitee consumes it (only together with the pairing)
                    ` || (newData.val() === null && ${verified} && data.child('email').val() === auth.token.email.toLowerCase()` +
                    ` && ${post(3, "'staffAccounts/' + $bid + '/' + $sid")}.val() === auth.uid)`,
                '.validate': "newData.hasChildren(['email', 'createdAt', 'expiresAt'])" +
                    " && newData.child('expiresAt').val() > now && newData.child('expiresAt').val() <= now + 691200000",
                email: { '.validate': "newData.isString() && newData.val().length <= 254 && newData.val() === newData.val().toLowerCase()" +
                    " && newData.val().matches(/^[^@ ]+@[^@ ]+\\.[^@ ]+$/)" },
                createdAt: { '.validate': 'newData.isNumber()' },
                expiresAt: { '.validate': 'newData.isNumber()' },
                '$other': { '.validate': false }
            }
        }
    },

    // reverse index for the signed-in user: which businesses do I work in?
    userBusinesses: {
        '$uid': {
            '.read': 'auth != null && auth.uid === $uid',
            '$bid': {
                '.write': `${isAdminRemoval}` +
                    ` || (newData.val() === null && auth != null && (auth.uid === $uid || ${isOwnerOf('$bid')}))` +
                    ` || (${verified} && auth.uid === $uid && !data.exists() && newData.val() === 'owner'` +
                    ` && ${post(3, "'businessMembers/' + $bid + '/' + $uid + '/role'")}.val() === 'owner')` +
                    ` || (${verified} && auth.uid === $uid && !data.exists() && newData.val() === 'staff'` +
                    ` && ${post(3, "'businessMembers/' + $bid + '/' + $uid + '/role'")}.val() === 'staff'` +
                    ` && ${post(3, "'staffAccounts/' + $bid + '/' + " + post(3, "'businessMembers/' + $bid + '/' + $uid + '/staffId'") + ".val()")}.val() === auth.uid)` +
                    ` || (${isOwnerOf('$bid')} && newData.val() === 'staff'` +
                    ` && ${post(3, "'businessMembers/' + $bid + '/' + $uid + '/role'")}.val() === 'staff')`,
                '.validate': "newData.val() === 'owner' || newData.val() === 'staff'"
            }
        }
    },

    // ---------- business data ----------
    businesses: {
        '$bid': {
            // staff and services: readable by the public while the business is approved, always by its owner,
            // its staff members and the platform admin; writable by the owner only.
            staff: {
                '.read': `${statusOf('$bid')} === 'approved' || ${isMemberOf('$bid')} || ${isAdmin}`,
                '$staffId': {
                    // never deleted (appointment history keeps pointing at it): deactivate instead
                    // new records must use one of the few allowed ids (= the per-business staff limit); existing records (any id) stay editable
                    '.write': `${isOwnerOf('$bid')} && newData.exists() && (data.exists() || $staffId.matches(/${keys.staffKeys}/))`,
                    '.validate': "newData.hasChildren(['name', 'active', 'createdAt'])" +
                        " && (!data.exists() || newData.child('createdAt').val() === data.child('createdAt').val())",
                    name: { '.validate': line(1, 60) },
                    title: { '.validate': line(0, 60) },
                    active: { '.validate': 'newData.isBoolean()' },
                    createdAt: { '.validate': 'newData.isNumber()' },
                    '$other': { '.validate': false }
                }
            },
            // ---- opening hours, settings, time off (Phase 5) ----
            settings: {
                '.read': `${statusOf('$bid')} === 'approved' || ${isMemberOf('$bid')} || ${isAdmin}`,
                '.write': isOwnerOf('$bid'),
                '.validate': "newData.hasChildren(['slotMinutes', 'maxAdvanceDays'])",
                slotMinutes: { '.validate': 'newData.val() === 15 || newData.val() === 30 || newData.val() === 60' },
                maxAdvanceDays: { '.validate': 'newData.isNumber() && newData.val() >= 1 && newData.val() <= 180 && newData.val() % 1 === 0' },
                cancelWindowHours: { '.validate': 'newData.isNumber() && newData.val() >= 0 && newData.val() <= 168 && newData.val() % 1 === 0' },
                '$other': { '.validate': false }
            },
            hours: {
                '.read': `${statusOf('$bid')} === 'approved' || ${isMemberOf('$bid')} || ${isAdmin}`,
                '.write': isOwnerOf('$bid'),
                '$wd': dayShape()
            },
            // per-staff override of the business hours (weekday -> same shape)
            staffHours: {
                '.read': `${statusOf('$bid')} === 'approved' || ${isMemberOf('$bid')} || ${isAdmin}`,
                '$staffId': {
                    '.write': `(${isOwnerOf('$bid')} || ${isStaffSelf('$bid', '$staffId')})` +
                        " && newData.parent().parent().child('staff').child($staffId).exists()",
                    '$wd': dayShape()
                }
            },
            // blocked intervals of one staff member on one date ("00:00"-"24:00" = whole day)
            timeOff: {
                '.read': `${statusOf('$bid')} === 'approved' || ${isMemberOf('$bid')} || ${isAdmin}`,
                '$staffId': {
                    '.write': `(${isOwnerOf('$bid')} || ${isStaffSelf('$bid', '$staffId')})` +
                        " && newData.parent().parent().child('staff').child($staffId).exists()",
                    '$date': {
                        '$blk': {
                            '.validate': `$date.matches(${DATE}) && $blk.matches(/^t[0-3]$/)` +
                                " && newData.hasChildren(['from', 'to']) && newData.child('from').val() < newData.child('to').val()",
                            from: { '.validate': `newData.isString() && newData.val().matches(${TIME})` },
                            to: { '.validate': `newData.isString() && newData.val().matches(${TIME_END})` },
                            note: { '.validate': line(0, 100) },
                            '$other': { '.validate': false }
                        }
                    }
                }
            },
            services: {
                '.read': `${statusOf('$bid')} === 'approved' || ${isMemberOf('$bid')} || ${isAdmin}`,
                '$svcId': {
                    // new records must use one of the allowed ids (= the per-business service limit); existing records stay editable/removable
                    '.write': `${isOwnerOf('$bid')} && (data.exists() || $svcId.matches(/${keys.serviceKeys}/))`,
                    '.validate': "newData.hasChildren(['name', 'price', 'durationMin', 'active', 'createdAt'])" +
                        " && (!data.exists() || newData.child('createdAt').val() === data.child('createdAt').val())",
                    name: { '.validate': line(1, 80) },
                    description: { '.validate': text(0, 300) },
                    price: { '.validate': 'newData.isNumber() && newData.val() >= 0 && newData.val() <= 100000' },
                    durationMin: { '.validate': 'newData.isNumber() && newData.val() >= 5 && newData.val() <= 480 && newData.val() % 5 === 0' },
                    active: { '.validate': 'newData.isBoolean()' },
                    // only staff of THIS business can be assigned (checked against the post-write state)
                    staffIds: {
                        '$sid': { '.validate': "newData.val() === true && newData.parent().parent().parent().parent().child('staff').child($sid).exists()" }
                    },
                    createdAt: { '.validate': 'newData.isNumber()' },
                    updatedAt: { '.validate': 'newData.isNumber()' },
                    '$other': { '.validate': false }
                }
            },
            profile: {
                '.read': `${statusOf('$bid')} === 'approved' || ${isOwnerOf('$bid')} || ${isAdmin}`,
                // Once a business is approved (or suspended) its public identity (name, address, phone, category ...) is frozen for the owner:
                // only the platform admin may change it. This is the re-review rule: a malicious owner cannot swap an approved business for
                // different content afterwards. (The owner can edit while the application is still pending.)
                '.write': `${isAdmin} || (${isOwnerOf('$bid')} && ${statusOf('$bid')} === 'pending')` +
                    ` || (${verified} && !data.exists() && ${post(3, "'businessStatus/' + $bid")}.val() === 'pending')`,
                '.validate': "newData.hasChildren(['name', 'slug', 'city', 'category', 'timezone', 'ownerUid', 'createdAt'])" +
                    ' && newData.child(\'ownerUid\').val() === (data.exists() ? data.child(\'ownerUid\').val() : auth.uid)' +
                    ' && (!data.exists() || newData.child(\'slug\').val() === data.child(\'slug\').val())' +
                    ' && (!data.exists() || newData.child(\'createdAt\').val() === data.child(\'createdAt\').val())',
                name: { '.validate': line(2, 80) },
                slug: { '.validate': 'newData.isString() && newData.val().matches(/^[a-z0-9][a-z0-9-]{2,39}$/)' },
                description: { '.validate': text(0, 500) },
                address: { '.validate': line(0, 200) },
                city: { '.validate': line(1, 60) },
                phone: { '.validate': `newData.isString() && newData.val().matches(${PHONE})` },
                category: { '.validate': CATEGORIES.map(c => `newData.val() === '${c}'`).join(' || ') },
                timezone: { '.validate': "newData.val() === 'Europe/Istanbul'" }, // the booking rules assume UTC+3
                ownerUid: { '.validate': 'newData.isString()' },
                createdAt: { '.validate': 'newData.isNumber()' },
                '$other': { '.validate': false }
            }
        }
    },

    // ---------- public search index (approved businesses only) ----------
    directory: {
        '.read': true,
        '$bid': {
            '.write': `${isAdmin} || (${isOwnerOf('$bid')} && ${statusOf('$bid')} === 'approved')`,
            '.validate': "newData.hasChildren(['name', 'slug', 'city', 'category'])" +
                ` && newData.child('name').val() === ${post(2, "'businesses/' + $bid + '/profile/name'")}.val()` +
                ` && newData.child('slug').val() === ${post(2, "'businesses/' + $bid + '/profile/slug'")}.val()` +
                ` && newData.child('city').val() === ${post(2, "'businesses/' + $bid + '/profile/city'")}.val()` +
                ` && newData.child('category').val() === ${post(2, "'businesses/' + $bid + '/profile/category'")}.val()`,
            name: { '.validate': 'newData.isString()' },
            slug: { '.validate': 'newData.isString()' },
            city: { '.validate': 'newData.isString()' },
            category: { '.validate': 'newData.isString()' },
            '$other': { '.validate': false }
        }
    }
});
