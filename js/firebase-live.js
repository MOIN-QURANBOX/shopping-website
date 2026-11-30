/*
 * MOIN QURAN BOX — secure Firebase Realtime Database bridge (v20).
 * Public GitHub Pages JS: ONLY Firebase public web config belongs here.
 * Never put Firebase service account keys, database secrets or admin PINs here.
 * The Firebase Database security rules are the actual authorization boundary.
 */
(() => {
  'use strict';
  const FB = {
    apiKey: 'AIzaSyBcqj1WRGKYYgG3hONHjh3bfgXOwyUuyVM',
    authDomain: 'moin-quran-box.firebaseapp.com',
    projectId: 'moin-quran-box',
    databaseURL: 'https://moin-quran-box-default-rtdb.firebaseio.com',
    appId: '1:623897373952:web:0514b4f11bcc977da3d7e5',
    messagingSenderId: '623897373952',
    storageBucket: 'moin-quran-box.firebasestorage.app'
  };
  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const textError = error => String(error?.message || error || 'Unknown error').slice(0,220);
  const safeTrackingUrl = src => {
    if (!src) return '';
    try {
      const url = new URL(String(src).trim());
      return url.protocol === 'https:' && !url.username && !url.password && url.hostname ? url.href : '';
    } catch { return ''; }
  };
  const SHIP_STATUSES = ['Requested','Payment Pending','Confirmed','Processing','Packed','Shipped','In Transit','Out for Delivery','Delivered','Returned','Cancelled'];
  const REQUIRES_DISPATCH_PAYMENT = ['Shipped','In Transit','Out for Delivery','Delivered'];
  const needsUpiVerification = o => ['Manual UPI','To be arranged'].includes(String(o?.paymentMethod||'')) && o?.paymentStatus!=='verified';
  const blockPendingRazorpayStatus = (o,next) => o?.paymentMethod==='Razorpay' && o.paymentStatus!=='verified' && !['Payment Pending','Cancelled'].includes(next);
  const shipmentFor = o => {
    const s=o?.shipping && typeof o.shipping==='object' ? o.shipping : {};
    return {
      carrier:String(s.carrier ?? o?.courierName ?? '').slice(0,100),
      trackingNumber:String(s.trackingNumber ?? o?.awb ?? '').slice(0,120),
      trackingUrl:safeTrackingUrl(s.trackingUrl ?? o?.trackingUrl ?? ''),
      dispatchDate:String(s.dispatchDate||'').slice(0,10),
      eta:String(s.eta||'').slice(0,10),
      deliveredDate:String(s.deliveredDate||'').slice(0,10),
      notes:String(s.notes||'').slice(0,500)
    };
  };
  const safeImage = src => {
    try { const u = new URL(src); return u.protocol === 'https:' ? u.href : ''; } catch { return ''; }
  };
  // V35.3: only catalog photos may contain compact JPEG/WebP data URLs.
  // Never accept SVG, HTML, arbitrary data URLs or unbounded base64 strings.
  const safeProductImage = src => {
    if(typeof src!=='string') return '';
    const data=src.trim();
    if(data.length<=70000 && /^data:image\/(?:jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(data)) return data;
    if(data.length<=1200) return safeImage(data);
    return '';
  };
  const price = n => Number.isFinite(Number(n)) ? Math.max(0, Number(n)) : 0;
  const publicKeys = ['brandName','urduSubtitle','proprietor','address','phone1','phone2','whatsappPhone','instagramHandle','whatsappGreeting','announcement','maintenanceMode'];
  const publicConfig = () => Object.fromEntries(publicKeys.map(k => [k, config[k] ?? '']));
  const cleanSettings = () => {
    const copy = JSON.parse(JSON.stringify(config));
    delete copy.apiGateway; // never put SMS keys/webhook secrets into web database
    return { config: copy, coupons: coupons.map(c => ({code:c.code,type:c.type,discount:c.discount,minOrder:c.minOrder})) };
  };
  // Authorization is determined from Firebase /admins or /staffRoles — never from localStorage.
  const isAdmin = () => !!live.uid && live.verifiedAdmin && ['admin','owner','manager'].includes(currentUser?.role);
  const isSuperAdmin = () => isAdmin() && currentUser.role==='admin';
  const canEditStore = () => isAdmin() && ['admin','owner'].includes(currentUser.role);
  const canManageOrders = () => isAdmin();
  const ensureAdmin = () => { if (!canManageOrders()) { alert('Sign in as verified Super Admin, Owner or Manager staff.'); return false; } return true; };
  const ensureStoreEditor = () => { if (!canEditStore()) { alert('Only Super Admin and Owner may edit store products or settings.'); return false; } return true; };
  const ensureSuperAdmin = () => { if (!isSuperAdmin()) { alert('Only the verified Super Admin can manage staff roles.'); return false; } return true; };
  const syncStaffNavigation = signedIn => {
    $('staffLoginNavBtn')?.classList.toggle('hidden',!!signedIn);
    $('staffDashboardNavBtn')?.classList.toggle('hidden',!signedIn);
    $('staffLogoutNavBtn')?.classList.toggle('hidden',!signedIn);
  };
  const live = {
    uid: null, verifiedAdmin: false, activeRole: null, staffRecords: {}, catalogPublished: false, db: null, auth: null,
    applying: false, settingsReady: false, lastSettings: '', saveTimer: null,
    unsubs: [], started: false, profiles: {}, cartActivity: {}, salesResetAt: 0, staffEvents: {}, adminControls: {},
    orderNotes:{}, orderArchive:{}, publicFeaturedCollectionEnabled:false,
    guestMessage: 'No confirmed cloud catalog yet. Sample collection shown for preview only.',
    setStatus(message, state='waiting') {
      const el=$('liveSyncBanner'); if (!el) return;
      el.textContent=message;
      el.style.background=state==='ok'?'#e1f5e8':state==='bad'?'#ffe3e0':'#fcf5dc';
      el.style.color=state==='ok'?'#185b37':state==='bad'?'#922828':'#5d481b';
    },
    on(path, fn, fallback, options={}) {
      const reference=this.db.ref(path);
      const handler=snap=>fn(snap.val());
      reference.on('value',handler, error=> {
        // Staff Roles are intentionally not available until reviewed V23 rules
        // are published. Keep ALL database permissions unchanged: report this
        // optional admin-only feature inside its panel, not on the storefront.
        const permissionDenied=/permission[_-]?denied/i.test(String(error?.code||'')) ||
          /permission[- ]denied/i.test(String(error?.message||''));
        if(!(options.optionalRead && permissionDenied))
          this.setStatus('Firebase read error: '+textError(error),'bad');
        if(fallback) fallback(error);
      });
      this.unsubs.push(()=>reference.off('value',handler));
    },
    stopPrivate() { for(const unsubscribe of this.unsubs.splice(2)) unsubscribe(); },
    start() {
      if(this.started) return;
      this.started=true;
      localStorage.removeItem('mqb_v19_session');
      // This legacy store used insecure local username/password records.
      // They are NOT imported into Firebase or used for authorization.
      if(!window.firebase?.auth || !window.firebase?.database) {
        this.setStatus('Firebase SDK could not load. Browsing previews only; secure orders unavailable.','bad');
        return;
      }
      try {
        const app=firebase.apps.length ? firebase.app() : firebase.initializeApp(FB);
        this.db=app.database();         this.auth=app.auth();
        // Keep signed-in staff sessions across refreshes until they explicitly log out.
        this.auth.setPersistence(firebase.auth.Auth.Persistence.LOCAL).catch(e=>console.warn('Firebase persistence unavailable:',e?.code||e));
        this.setStatus('Connecting to live Islamic catalog…');
        this.on('catalog', data => {
          const entries=Object.entries(data || {});
          this.catalogLoaded=true;
          this.catalogPublished=entries.length>0;
          this.catalogArchived=entries.filter(([,v])=>v&&typeof v.title==='string'&&v.active===false).map(([id,v])=>({id,...v}));
          if(entries.length) {
            products=entries.filter(([,v])=>v&&typeof v.title==='string'&&v.active!==false).map(([id,v]) => ({
              id, title:v.title, category:v.category||'Islamic Products',
              salePrice:price(v.salePrice ?? v.price), oldPrice:price(v.oldPrice),
              wholesalePrice:price(v.wholesalePrice), stock:Math.max(0,Number(v.stock)||0),
              image:safeProductImage(v.image), image2:safeProductImage(v.image2), gifUrl:safeImage(v.gifUrl),
              desc:String(v.desc ?? v.description ?? '').slice(0,3000),color:String(v.color ?? v.colour ?? '').slice(0,120),
              staffScore:Number.isInteger(Number(v.staffScore)) && Number(v.staffScore)>=1 && Number(v.staffScore)<=5 ? Number(v.staffScore) : null,
              sku:v.sku || id
            }));
          } else {
            // Do not show cached/demo inventory when the cloud catalog is empty.
            products=[];
            this.setStatus('No published products are available.','waiting');
          }
          document.documentElement.classList.add('mqb42-catalog-ready');
          document.getElementById('mqb42CatalogLoading')?.remove();
          window.dispatchEvent(new Event('mqb:catalog-loaded'));
          renderCategoryChips(); renderProducts();
          renderAdminInventory(); renderPosCatalog();
          window.mqb33RefreshArchived?.();
          const counter=$('cloudAdminCatalogInfo');
          if(counter) counter.textContent=entries.length+' cloud products. Import missing items from data/products.json only after checking existing inventory.';
          if(entries.length) this.setStatus('✓ Live product catalog connected · Updates appear automatically','ok');
        });
        this.on('publicSettings', data => {
          if(!data || typeof data!=='object') return;
          for(const k of publicKeys) if(Object.prototype.hasOwnProperty.call(data,k)) config[k]=data[k];
          this.publicFeaturedCollectionEnabled=data.featuredCollectionEnabled===true;
          // V41: public payment availability is controlled by Firebase, not local settings.
          window.MQB41_PAYMENT_FLAGS={manualUpiEnabled:data.manualUpiEnabled!==false};
          window.MQB42_COD_ENABLED=data.codEnabled!==false;
          window.MQB42_GIFT_OFFERS=data.giftOffers && typeof data.giftOffers==='object' ? data.giftOffers : null;
          window.MQB42_ANALYTICS_ENABLED=data.visitorAnalyticsEnabled===true;
          window.mqb42ConfigureVisitors?.();
          window.mqb41RenderPublicPaymentFlags?.();
          window.mqb42RenderPaymentFlags?.();
          window.mqb42RenderOffers?.();
          if(!config.featureToggles)config.featureToggles={};
          config.featureToggles.featuredCollection=this.publicFeaturedCollectionEnabled;
          renderAdminFeatureToggles();
          // Public social values win over an older administrator settings snapshot.
          this.publicSocial=Object.fromEntries(['whatsappPhone','instagramHandle','whatsappGreeting'].filter(k=>Object.prototype.hasOwnProperty.call(data,k)).map(k=>[k,data[k]]));
          // V29 public QR config: read-only to customers; authorized staff publish via Firebase rules.
          this.publicPayment={upiId:String(data.paymentUpiId||''),payee:String(data.paymentPayeeName||''),qrImage:String(data.paymentQrImage||'')};
          window.mqb29RefreshQrAdmin?.();
          config.customCategories=Array.isArray(data.customCategories) ? data.customCategories.filter(x=>typeof x==='string').slice(0,75) : [];
          renderCategoryChips();refreshProductCategoryOptions();renderCustomCategoryList();
          syncLiveCmsUI(); renderProducts();
        });
        this.auth.onAuthStateChanged(u=>{
          if(u && this.uid===u.uid && this.appliedUserUID===u.uid) return;
          this.applySession(u).catch(err=>this.setStatus('Login state error: '+textError(err),'bad'));
        });
      } catch(err) { this.setStatus('Firebase initialization failed: '+textError(err),'bad'); }
    },
    async applySession(u) {
      const epoch=this.sessionEpoch=(this.sessionEpoch||0)+1;
      const prev=this.uid;
      this.stopPrivate(); this.uid=null; this.appliedUserUID=null; this.verifiedAdmin=false;this.activeRole=null;this.staffRecords={};
      this.settingsReady=false; this.lastSettings='';
      // NEVER show the previous account's cart or order data in a new session.
      cart=[]; wishlist=[]; orders=[]; currentUser=null; users=[];
      this.profiles={};this.cartActivity={};this.staffEvents={};this.adminControls={};this.orderNotes={};this.orderArchive={};posTicket=[]; selectedAdminCustomerUID='';
      // Clear prior admin-only DOM when switching accounts (prevents stale private records).
      for(const id of ['adminOrdersContainer','adminCustomersTableBody','adminOrderHistoryCount','adminCustomerSearchCount','custOrderList','custOrderCount','custProfContact','custProfName','trackingResultBox','shippingOrderSummary','staffRoleTable','staffRoleStatus','adminCustomerDetailContent','customerActivityRuleStatus','staffActivityList','staffActivityCount','staffActivityStatus','adminControlNotice']) {
        const node=$(id);if(node)node.textContent='';
      }
      if($('adminOrderHistorySearch'))$('adminOrderHistorySearch').value='';
      $('adminCustomerDetail')?.classList.add('hidden');
      if($('adminCustomerSearch'))$('adminCustomerSearch').value='';
      closeAdminDashboardModal(); closeCustomerProfileModal();
      syncStaffNavigation(false);
      $('cloudAdminQuickActions')?.classList.add('hidden');
      document.querySelectorAll('[data-admin-restricted]').forEach(el=>el.classList.add('hidden'));
      if(!u) {
        this.uid=null;
        cart=readStoredArray('mqb_v20_guest_cart') || [];
        wishlist=readStoredArray('mqb_v20_guest_wishlist') || [];
        updateCartUI(); syncCustomerHeaderUI();
        return;
      }
      this.uid=u.uid;
      // V25.8: anonymous Firebase identities allow checkout without public database writes.
      // Do not create a customer profile or expose registered-customer functions to guests.
      if(u.isAnonymous) {
        currentUser={id:u.uid,uid:u.uid,role:'guest',name:'Guest customer',email:''};
        try {cart=readStoredArray('mqb_v20_guest_cart') || [];} catch {cart=[];}
        try {wishlist=readStoredArray('mqb_v20_guest_wishlist') || [];} catch {wishlist=[];}
        updateCartUI(); syncCustomerHeaderUI();
        this.on('orderRequests/'+u.uid,record=>{
          if(this.uid!==u.uid)return;
          orders=Object.entries(record||{}).filter(([,v])=>v&&typeof v==='object')
            .map(([key,v])=>({...v,__uid:u.uid,__key:key,orderId:v.orderId||key}));
        });
        this.appliedUserUID=u.uid;
        this.setStatus('✓ Guest checkout ready · No registration required','ok');
        return;
      }
      // The admin record was manually created in Firebase; the client cannot create it.
      const adminSnap=await this.db.ref('admins/'+u.uid).once('value');
      if(this.uid!==u.uid || epoch!==this.sessionEpoch) return;
      const masterAdmin=adminSnap.val()===true;
      const staffSnap=masterAdmin?null:await this.db.ref('staffRoles/'+u.uid).once('value').catch(()=>null); // V22 customer logins still work before V23 rules are published
      if(this.uid!==u.uid || epoch!==this.sessionEpoch) return;
      const staff=staffSnap?.val();
      const staffRole=staff && staff.active===true && ['owner','manager'].includes(staff.role) ? staff.role : null;
      if(staff && !staffRole) {
        this.setStatus('Staff access is disabled. Contact your Super Admin.','bad');
        await this.auth.signOut();return;
      }
      this.activeRole=masterAdmin?'admin':staffRole;
      this.verifiedAdmin=!!this.activeRole;
      if(this.verifiedAdmin) {
        currentUser={id:u.uid,uid:u.uid,username:u.email,email:u.email,
          name:masterAdmin?(u.displayName||'Super Admin'):(staff.name||u.email),role:this.activeRole};
        syncStaffNavigation(true);
        $('cloudAdminQuickActions')?.classList.toggle('hidden', !canEditStore());
        if(!masterAdmin){
          // Revoke or demote access in all live sessions immediately after a role change.
          this.on('staffRoles/'+u.uid, record=>{
            if(this.uid!==u.uid)return;
            if(!record||record.active!==true||!['owner','manager'].includes(record.role)){
              this.setStatus('Your staff access has been revoked. Signing out.','bad');
              this.auth.signOut().catch(()=>{});return;
            }
            if(currentUser && currentUser.role!==record.role){this.applySession(u).catch(()=>{});}
          },error=>{
            // A transient/offline role listener error is NOT an instruction to log out.
            // Keep existing auth session; Firebase rules still enforce access to data.
            this.setStatus('Staff permissions could not be refreshed: '+textError(error),'bad');
          });
        } else {
          this.on('staffRoles', records=>{
            if(this.uid!==u.uid)return;
            this.staffRecords=records||{};
            renderStaffRoleTable();
            const notice=$('staffRoleStatus');
            if(notice && notice.dataset.staffReadWarning==='true'){
              notice.textContent='';
              delete notice.dataset.staffReadWarning;
            }
          }, error=>{
            if(this.uid!==u.uid)return;
            this.staffRecords={};
            renderStaffRoleTable();
            const notice=$('staffRoleStatus');
            if(notice){
              notice.dataset.staffReadWarning='true';
              notice.className='text-xs text-amber-800';
              notice.textContent=/permission[_-]?denied/i.test(String(error?.code||'')) ||
                /permission[- ]denied/i.test(String(error?.message||''))
                ? 'Staff Roles are not activated in Firebase yet. Keep the current database rules unchanged until the reviewed staff permissions are ready. Existing customer and Super Admin features can still work.'
                : 'Staff Roles could not be loaded: '+textError(error);
            }
          }, {optionalRead:true});
        }
        this.on('adminControls',record=>{
          this.adminControls=record||{};
          this.salesResetAt=Number(record?.salesResetAt)||this.salesResetAt||0;
          updateAnalytics();renderAdminOrders();renderAdminCustomers();renderStaffHistoryControls();
        },()=>{
          const n=$('adminControlNotice');if(n)n.textContent='History controls need the V25.5 Firebase rules review before synchronization.';
        },{optionalRead:true});
        if(isSuperAdmin())this.on('staffActivity',record=>{
          this.staffEvents=record||{};renderStaffActivity();
        },()=>{
          const n=$('staffActivityStatus');if(n)n.textContent='Staff activity needs the reviewed Firebase permissions before logs can be displayed.';
        },{optionalRead:true});
        if(this.activeRole==='owner'||this.activeRole==='manager'){
          // Best-effort record of login; individual actions are also logged below.
          Promise.resolve().then(()=>logStaffActivity('staff_login','Signed in to staff dashboard'));
        }
        this.posSales=[];this.customerOrdersForAdmin=[];
        this.on('orderRequests', record=>{
          if(!isAdmin()) return;
          const all=[];
          for(const [ownerUid,items] of Object.entries(record||{})) for(const [key,value] of Object.entries(items||{})) {
            if(value&&typeof value==='object') all.push({...value, __uid:ownerUid,__key:key,orderId:value.orderId||key});
          }
          this.customerOrdersForAdmin=all;
          this.updateAdminOrders();
        });
        // Read-only archive flags for verified Manager/Owner/Admin. Manager read access
        // requires the accompanying narrowly scoped Firebase rules update.
        this.on('adminData/orderArchive',record=>{this.orderArchive=record||{};renderAdminOrders();},error=>{
          this.setStatus('Order archive flags could not be loaded: '+textError(error),'bad');
        },{optionalRead:true});
        if(canEditStore()) {
          // Private staff notes remain limited to Super Admin and Owner.
          this.on('adminData/orderNotes',record=>{this.orderNotes=record||{};renderAdminOrders();},error=>{
            this.setStatus('Staff notes could not be loaded: '+textError(error),'bad');
          },{optionalRead:true});
          this.on('adminData/posSales', record=>{
            this.posSales=Object.entries(record||{}).filter(([,v])=>v?.status!=='PendingStock').map(([key,v])=>({...v,__key:key,channel:'Showroom POS'}));
            this.updateAdminOrders();
          });
        }
        this.on('customerProfiles', record=>{this.profiles=record||{};renderAdminCustomers();renderAdminOrders();});
        // Signed-in cart event history is private. If rules aren't published yet, leave prior features working.
        this.on('customerCartActivity', record=>{
          this.cartActivity=record||{};
          renderAdminCustomers();
          if(selectedAdminDetailUID) renderAdminCustomerDetails(selectedAdminDetailUID);
        }, error=>{
          const el=$('customerActivityRuleStatus');
          if(el){el.classList.remove('hidden');el.textContent='Cart activity needs the accompanying Firebase rules update before it can sync. Existing customer and order information remains available.';}
        }, {optionalRead:true});
        if(canEditStore()){
          this.on('adminData/settings', data=>{
            if(data && typeof data==='object') {
              this.applying=true;
              if(data.config) {
                const publicCategories=Array.isArray(config.customCategories)?config.customCategories:[];
                config={...config,...data.config,...(this.publicSocial||{}),featureToggles:{...config.featureToggles,...data.config.featureToggles},customCategories:publicCategories};
                // Public Firebase flag overrides older staff settings snapshots.
                config.featureToggles.featuredCollection=this.publicFeaturedCollectionEnabled===true;
                // The historic second branch stays in prior Firebase records, but is not shown in the website.
                config.branches=Array.isArray(config.branches)?config.branches.filter(b=>b && b.id==='branch-1'):[];
              }
              // Public category data is canonical. Do not overwrite it with old settings snapshots.
              if(Array.isArray(data.coupons)) coupons=data.coupons;
              this.applying=false;
              syncLiveCmsUI();renderProducts();renderCouponsTable();renderAdminFeatureToggles();
            }
            this.settingsReady=true;
            this.lastSettings=JSON.stringify(cleanSettings());
          });
          this.on('adminData/salesResetAt',data=>{this.salesResetAt=Number(data)||0;updateAnalytics();});
        }
        this.setStatus('✓ Firebase verified '+(this.activeRole==='admin'?'Super Admin':this.activeRole==='owner'?'Owner':'Manager')+' · Shared store data online','ok');
      } else {
        currentUser={id:u.uid,uid:u.uid,username:u.email,email:u.email,phone:'',name:u.displayName||u.email||'Customer',role:'customer',addresses:[]};
        this.on('customerProfiles/'+u.uid, profile=>{
          if(this.uid!==u.uid || !profile) return;
          currentUser={...currentUser,...profile,role:'customer',id:u.uid,uid:u.uid,username:u.email,email:u.email};
          syncCustomerHeaderUI();
        });
        this.on('customerCarts/'+u.uid,items=>{
          if(this.uid!==u.uid) return;
          cart=Array.isArray(items)?items:[]; updateCartUI();
        });
        this.on('customerWishlists/'+u.uid,items=>{
          if(this.uid!==u.uid) return;
          wishlist=Array.isArray(items)?items:[];renderProducts();
        });
        this.on('orderRequests/'+u.uid,record=>{
          if(this.uid!==u.uid) return;
          orders=Object.entries(record||{}).filter(([,v])=>v&&typeof v==='object').map(([key,v])=>({...v,__uid:u.uid,__key:key,orderId:v.orderId||key})).sort((a,b)=>String(b.date||'').localeCompare(String(a.date||'')));
          if(!$('customerProfileModal')?.classList.contains('hidden')) renderCustProfileOrders();
        });
        this.setStatus('✓ Signed in · Your cart and orders are account-specific','ok');
      }
      this.appliedUserUID=u.uid;
      updateCartUI();syncCustomerHeaderUI();
    },
    updateAdminOrders() {
      orders=[...(this.customerOrdersForAdmin||[]),...(this.posSales||[])].sort((a,b)=>(b.date||'').localeCompare(a.date||''));
      renderAdminOrders(); updateAnalytics();
    },
    async signIn(email,password,adminOnly=false) {
      if(!this.auth) throw Error('Firebase is not available. Check your network.');
      if(!email?.includes('@')) throw Error('Use your Firebase account EMAIL, not a four-digit PIN or phone number.');
      const response=await this.auth.signInWithEmailAndPassword(email.trim(),password);
      if(adminOnly) {
        const snap=await this.db.ref('admins/'+response.user.uid).once('value');
        let authorized=snap.val()===true;
        if(!authorized){
          const roleSnap=await this.db.ref('staffRoles/'+response.user.uid).once('value');
          authorized=roleSnap.val()?.active===true && ['owner','manager'].includes(roleSnap.val()?.role);
        }
        if(!authorized) {
          await this.auth.signOut();
          throw Error('This email has no active Super Admin, Owner or Manager access.');
        }
        await this.applySession(response.user);
      }
      return response;
    },
    async createStaff({name,email,role}) {
      if(!isSuperAdmin()) throw Error('Only Super Admin can create staff accounts.');
      name=String(name||'').trim();email=String(email||'').trim().toLowerCase();
      if(name.length<2||name.length>120) throw Error('Staff name must have 2–120 characters.');
      if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||email.length>254) throw Error('Enter a valid staff email address.');
      if(!['owner','manager'].includes(role)) throw Error('Choose Owner or Manager.');
      // Firebase secondary app prevents staff creation from signing out the Super Admin.
      const appName='mqb-staff-provision-'+Date.now()+'-'+Math.random().toString(36).slice(2);
      const secondary=firebase.initializeApp(FB,appName);
      const secondaryAuth=secondary.auth();
      let createdUser=null;let granted=false;
      try {
        const random=new Uint8Array(36);
        crypto.getRandomValues(random);
        const randomPassword='Aa1!'+Array.from(random,b=>b.toString(16).padStart(2,'0')).join('');
        const account=await secondaryAuth.createUserWithEmailAndPassword(email,randomPassword);
        createdUser=account.user;
        const uid=account.user.uid;
        await this.db.ref('staffRoles/'+uid).set({
          name,email,role,active:true,createdBy:this.uid,
          createdAt:firebase.database.ServerValue.TIMESTAMP,
          updatedAt:firebase.database.ServerValue.TIMESTAMP
        });
        granted=true;
        let resetSent=false;
        try {await this.sendPasswordReset(email);resetSent=true;}catch(error){
          this.setStatus('Staff created, but password setup email failed: '+textError(error),'bad');
        }
        return {uid,resetSent};
      } catch(error) {
        if(createdUser && !granted){
          try{await createdUser.delete();}catch(_){}
        }
        if(error?.code==='auth/email-already-in-use') throw Error('This email already has a Firebase account. For safety, assign an existing account using its verified Firebase UID in the staff management section.');
        throw error;
      } finally {
        try{await secondaryAuth.signOut();}catch(_){}
        try{await secondary.delete();}catch(_){}
      }
    },
    async assignExistingStaff({uid,name,email,role}){
      if(!isSuperAdmin())throw Error('Super Admin access required.');
      uid=String(uid||'').trim();name=String(name||'').trim();email=String(email||'').trim().toLowerCase();
      if(!/^[A-Za-z0-9_-]{10,128}$/.test(uid))throw Error('Enter the actual Firebase Authentication UID.');
      if(uid===this.uid)throw Error('Do not change the Super Admin account.');
      if(name.length<2||name.length>120||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))throw Error('Enter a valid staff name and email.');
      if(!['owner','manager'].includes(role))throw Error('Invalid staff role.');
      const admin=(await this.db.ref('admins/'+uid).once('value')).val();
      if(admin===true)throw Error('Cannot overwrite another Super Admin.');
      // Realtime Database rules cannot prove a typed UID matches a typed email.
      // Super Admin must verify UID + email in Firebase Authentication first.
      const old=(await this.db.ref('staffRoles/'+uid).once('value')).val();
      await this.db.ref('staffRoles/'+uid).set({
        ...old,name,email,role,active:true,
        createdBy:old?.createdBy||this.uid,
        createdAt:old?.createdAt||firebase.database.ServerValue.TIMESTAMP,
        updatedAt:firebase.database.ServerValue.TIMESTAMP
      });
    },
    async editStaffRole(uid,{role,active}){
      if(!isSuperAdmin())throw Error('Super Admin access required.');
      if(uid===this.uid)throw Error('Cannot modify your own Super Admin account.');
      if(!['owner','manager'].includes(role)||typeof active!=='boolean')throw Error('Invalid staff role or status.');
      const ref=this.db.ref('staffRoles/'+uid);
      const snap=await ref.once('value');
      if(!snap.exists())throw Error('Staff account not found.');
      await ref.update({role,active,updatedAt:firebase.database.ServerValue.TIMESTAMP});
    },
    async sendPasswordReset(email) {
      if (!this.auth) throw Error('Firebase Authentication is unavailable. Please try again later.');
      const address=String(email||'').trim();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address) || address.length>254) throw Error('Enter a valid registered email address.');
      // Firebase sends the secure email. Never handle or store customer passwords ourselves.
      // Do not expose whether an account exists.
      await this.auth.sendPasswordResetEmail(address);
    },
    async register({name,phone,email,password}) {
      if(!this.auth) throw Error('Firebase connection unavailable.');
      if(!email || !email.includes('@')) throw Error('A real email address is required.');
      if(password.length<8) throw Error('Use at least 8 characters for your password.');
      const response=await this.auth.createUserWithEmailAndPassword(email,password);
      const p={name:name.slice(0,120), phone:phone.slice(0,18), email:response.user.email, createdAt:firebase.database.ServerValue.TIMESTAMP};
      await this.db.ref('customerProfiles/'+response.user.uid).set(p);
      return response;
    },
    async signOut() {
      await this.auth?.signOut();
      if(!this.auth){currentUser=null;cart=[];wishlist=[];updateCartUI();}
    },
    saveCart(change=null) {
      if(this.auth?.currentUser?.isAnonymous || currentUser?.role==='guest') {
        localStorage.setItem('mqb_v20_guest_cart',JSON.stringify(cart));
        return;
      }
      if(this.uid) {
        const uid=this.uid;
        this.db.ref('customerCarts/'+uid).set(cart).then(async()=>{
          // Record only authenticated customer events. These client-reported events are not a tamper-proof audit.
          if(!change || this.uid!==uid || currentUser?.role!=='customer')return;
          const event={productId:String(change.productId).slice(0,100),
            title:String(change.title||'Product').slice(0,120),
            action:change.action,qtyAfter:Math.max(0,Math.floor(Number(change.qtyAfter)||0)),
            at:firebase.database.ServerValue.TIMESTAMP};
          try{await this.db.ref('customerCartActivity/'+uid).push(event);}
          catch(error){
            // Old rules won't contain the path; never break an otherwise successful cart save.
            if(!/permission[-_ ]denied/i.test(textError(error))) console.warn('Cart activity not saved:',textError(error));
          }
        }).catch(e=>this.setStatus('Cart not saved: '+textError(e),'bad'));
      } else localStorage.setItem('mqb_v20_guest_cart',JSON.stringify(cart));
    },
    saveWishlist() {
      if(this.auth?.currentUser?.isAnonymous || currentUser?.role==='guest') {
        localStorage.setItem('mqb_v20_guest_wishlist',JSON.stringify(wishlist));
        return;
      }
      if(this.uid) this.db.ref('customerWishlists/'+this.uid).set(wishlist).catch(e=>this.setStatus('Wishlist not saved: '+textError(e),'bad'));
      else localStorage.setItem('mqb_v20_guest_wishlist',JSON.stringify(wishlist));
    },
    async saveProduct(product) {
      if(!canEditStore()) throw Error('Super Admin or Owner access required');
      const photo=safeProductImage(product.image);
      const photo2=safeProductImage(product.image2 || '');
      const gif=safeImage(product.gifUrl || '');
      if(product.image && !photo) throw Error('Main photo must be HTTPS or a compressed JPEG/WebP under 70 KB.');
      if(product.image2 && !photo2) throw Error('Second photo must be HTTPS or a compressed JPEG/WebP under 70 KB.');
      if(product.gifUrl && (!gif || !/\.gif$/i.test(new URL(gif).pathname))) throw Error('Animated preview must be a valid HTTPS URL ending in .gif.');
      if(!product.title || price(product.salePrice)<=0 || !Number.isInteger(Number(product.stock)) || Number(product.stock)<0) throw Error('Check title, price and stock.');
      const id=String(product.id || this.db.ref('catalog').push().key);
      if(!/^[a-zA-Z0-9_-]{1,100}$/.test(id)) throw Error('Invalid product ID.');
      const clean={title:product.title.slice(0,120),category:String(product.category).slice(0,90),
        salePrice:price(product.salePrice),oldPrice:price(product.oldPrice),
        stock:Number(product.stock),sku:String(product.sku||id).slice(0,100),
        image:photo,image2:photo2,gifUrl:gif,
        desc:String(product.desc ?? product.description ?? '').slice(0,3000),
        color:String(product.color ?? product.colour ?? '').slice(0,120),
        active:product.active!==false,
        updatedAt:firebase.database.ServerValue.TIMESTAMP};
      // Patch only these edited fields, preserving any other existing product metadata.
      await this.db.ref('catalog/'+id).update(clean);
      this.setStatus('✓ Product saved to Firebase. Devices updating…','ok');
    },
    async publishBrowserCatalog() {
      if(!ensureStoreEditor()) return;
      let data; try{data=JSON.parse(localStorage.getItem('mqb_v19_products')||'[]');}catch{data=[];}
      if(!Array.isArray(data)||!data.length) return alert('No legacy browser products found on this device.');
      if(!confirm('Import '+data.length+' previously saved browser products that do not exist in Firebase? Cloud products will not be overwritten.')) return;
      try {
        const existing=(await this.db.ref('catalog').once('value')).val()||{};
        let added=0;
        for(const p of data) if(p.id && !existing[p.id] && price(p.salePrice)>0) {await this.saveProduct(p);added++;}
        alert(added+' browser products imported. Review all stock and prices.');
      }catch(e){alert('Import failed: '+textError(e));}
    },
    async publishSampleCatalog() {
      if(!ensureStoreEditor()) return;
      if(!confirm('Import only missing products from data/products.json into Firebase? Existing cloud products and prices will be preserved. Check stock before accepting orders.')) return;
      try {
        const r=await fetch('data/products.json',{cache:'no-store'});
        if(!r.ok) throw Error('Could not fetch data/products.json (HTTP '+r.status+')');
        const sample=await r.json();
        const current=(await this.db.ref('catalog').once('value')).val()||{};
        let count=0;
        for(const p of sample) {
          if(!p.id || current[p.id]) continue;
          await this.saveProduct({...p, image:safeImage(p.image)}); count++;
        }
        alert(count+' missing catalog products imported. Existing Firebase products were not replaced.');
      }catch(e){alert('Catalog import failed: '+textError(e));}
    },
    async sendOrder(form) {
      if(!this.uid || !['customer','guest'].includes(currentUser?.role)) throw Error('Please use customer login or guest checkout to send an order request.');
      if(!this.catalogPublished) throw Error('No live cloud catalog has been published.');
      if(!['COD','Manual UPI','Razorpay'].includes(form.paymentMethod)) throw Error('Choose an available checkout payment method.');
      if(form.paymentMethod==='Manual UPI' && window.MQB41_PAYMENT_FLAGS?.manualUpiEnabled===false)
        throw Error('Manual UPI has been disabled by the store. Select Razorpay or Cash on Delivery.');
      if(form.paymentMethod==='COD' && window.MQB42_COD_ENABLED!==true)
        throw Error('Cash on delivery is unavailable. Please select Razorpay.');
      if(form.paymentMethod==='Razorpay' && window.mqb39RazorpayReady!==true)
        throw Error('Razorpay is not ready yet. Please choose COD or Manual UPI.');
      const cartItems=cart.map(item=>({id:item.id,qty:Math.max(1,Math.floor(Number(item.qty)||1))}));
      if(!cartItems.length) throw Error('Your bag is empty.');
      if(!/^[0-9]{6}$/.test(form.postalCode)) throw Error('Please enter a valid six-digit postal code.');
      if(!/^[0-9+() -]{10,18}$/.test(form.customerPhone)) throw Error('Please enter a valid mobile number.');
      const all=(await this.db.ref('catalog').once('value')).val()||{};
      const summary=[]; let estimate=0;
      for(const item of cartItems) {
        const p=all[item.id];
        if(!p || p.active===false || price(p.salePrice??p.price)<=0 || Number(p.stock)<item.qty) throw Error('Product unavailable, hidden, or out of stock. Update your cart before continuing.');
        const unit=price(p.salePrice??p.price);
        summary.push({id:item.id, title:String(p.title).slice(0,120), salePrice:unit,qty:item.qty});
        estimate+=unit*item.qty;
      }
      const orderId='MQB-REQ-'+Date.now().toString(36).toUpperCase()+'-'+Math.random().toString(36).slice(2,6).toUpperCase();
      const request={...form, uid:this.uid,orderId,items:summary,total:estimate,
        status:form.paymentMethod==='Razorpay'?'Payment Pending':'Requested',
        paymentStatus:form.paymentMethod==='Razorpay'?'pending':'unverified',
        date:new Date().toISOString(),
        // V48.2: Firebase resolves this value server-side on order creation.
        // COD cancellation rejects orders lacking this trusted timestamp.
        ...(form.paymentMethod==='COD'?{serverCreatedAtMs:firebase.database.ServerValue.TIMESTAMP}:{}),
        channel:'Website request',courierName:'Not assigned',awb:'',
        note:form.paymentMethod==='Razorpay'
          ?'Razorpay online payment pending. Automatically confirmed only after verified captured payment.'
          :'Estimate only. Owner confirms stock, delivery, price and payment.'};
      // V35.2 additive migration: SMS consent requires the optional rule update.
      // On older V34 rules retry preserving WhatsApp and email preferences;
      // V33 fallback without the whole consent field remains as before.
      // Do not claim SMS was requested if the old rules could not save consent.
      const orderRef=this.db.ref('orderRequests/'+this.uid).push();
      const isDenied=e=>/permission[_-]?denied/i.test(String(e?.code||'')+' '+String(e?.message||''));
      try { await orderRef.set(request); }
      catch(error) {
        if(!isDenied(error)||!request.orderUpdatesConsent)throw error;
        const v34={...request,orderUpdatesConsent:{whatsapp:request.orderUpdatesConsent.whatsapp,email:request.orderUpdatesConsent.email}};
        try {
          await orderRef.set(v34);
          this.setStatus('✓ Order saved. SMS preference not saved; V35.2 rules await activation.','waiting');
        }catch(error2){
          if(!isDenied(error2))throw error2;
          const legacy={...request};delete legacy.orderUpdatesConsent;
          await orderRef.set(legacy);
          this.setStatus('✓ Order saved. Optional message preferences await Firebase Rules activation.','waiting');
        }
      }
      cart=[];
      if(this.auth?.currentUser?.isAnonymous) localStorage.removeItem('mqb_v20_guest_cart');
      else await this.db.ref('customerCarts/'+this.uid).set([]);
      return {...request,__key:orderRef.key,__uid:this.uid};
    },
    maybePersistSettings() {
      if(this.applying || !this.settingsReady || !canEditStore()) return;
      const fingerprint=JSON.stringify(cleanSettings());
      if(fingerprint===this.lastSettings) return;
      clearTimeout(this.saveTimer);
      this.saveTimer=setTimeout(async()=>{
        const snapshot=cleanSettings();
        try {
          await this.db.ref('adminData/settings').set(snapshot);
          // Merge only changed public fields; never erase custom categories or unrelated settings.
          await this.db.ref('publicSettings').update(publicConfig());
          this.lastSettings=JSON.stringify(snapshot);
          this.setStatus('✓ Store settings saved in Firebase','ok');
          logStaffActivity('store_settings','Store settings saved');
        } catch(error) { this.setStatus('⚠ Changes are local; Firebase rejected save: '+textError(error),'bad'); }
      },700);
    }
  };
  window.mqbLive=live;
  // Repaired v19 missing handlers: these buttons previously did nothing.
  window.toggleTheme=()=>{
    const dark=document.documentElement.classList.toggle('dark');
    try{localStorage.setItem('mqb_theme',dark?'dark':'light');}catch{}
  };
  // V25.2: Admin-editable social links; writes only the public fields, never full orders/settings.
  window.populateSocialContactForm=()=>{
    if($('socialInstagramHandle')) $('socialInstagramHandle').value=String(config.instagramHandle||'');
    if($('socialWhatsAppNumber')) $('socialWhatsAppNumber').value=String(config.whatsappPhone||'');
    if($('socialWhatsAppGreeting')) $('socialWhatsAppGreeting').value=String(config.whatsappGreeting||'');
    if($('socialContactSaveStatus')) $('socialContactSaveStatus').textContent='';
  };
  window.saveSocialContacts=async e=>{
    e.preventDefault();
    if(!ensureStoreEditor())return;
    const status=$('socialContactSaveStatus'); const button=$('socialContactSaveBtn');
    const show=(message,bad=false)=>{if(status){status.textContent=message;status.className='text-xs '+(bad?'text-red-700':'text-emerald-800');}};
    const instagram=String($('socialInstagramHandle')?.value||'').trim().replace(/^@/,'');
    const phoneInput=String($('socialWhatsAppNumber')?.value||'').replace(/[^0-9]/g,'');
    const phone=phoneInput.length===12 && phoneInput.startsWith('91') ? phoneInput.slice(2) : phoneInput;
    const greeting=String($('socialWhatsAppGreeting')?.value||'').trim();
    if(instagram && !/^[A-Za-z0-9._]{1,30}$/.test(instagram)){show('Enter a valid Instagram username (letters, numbers, dot or underscore, up to 30 characters).',true);return;}
    if(!/^[6-9][0-9]{9}$/.test(phone)){show('Enter a valid Indian WhatsApp mobile number with 10 digits or +91 country code.',true);return;}
    if(greeting.length>220){show('WhatsApp message must be 220 characters or fewer.',true);return;}
    if(!live.db){show('Firebase is not connected. Social links were not saved.',true);return;}
    if(button)button.disabled=true;
    show('Saving social links to Firebase…');
    try{
      const fields={instagramHandle:instagram,whatsappPhone:phone,whatsappGreeting:greeting};
      await live.db.ref('publicSettings').update(fields);
      Object.assign(config,fields);
      localStorage.setItem('mqb_v19_config',JSON.stringify(config));
      syncLiveCmsUI();
      show('✓ Instagram and WhatsApp links saved. Customers can see the updated links.');
    }catch(error){show('Firebase did not save the links: '+textError(error),true);}
    finally{if(button)button.disabled=false;}
  };
  window.openContactModal=()=>$('contactModal')?.classList.remove('hidden');
  window.closeContactModal=()=>$('contactModal')?.classList.add('hidden');
  try{if(localStorage.getItem('mqb_theme')==='dark') document.documentElement.classList.add('dark');}catch{}


  // --- Firebase password recovery (does not modify user data or account roles) ---
  let resetReturnTo='customer';
  window.openPasswordResetModal=(from='customer')=>{
    resetReturnTo=from==='admin'?'admin':'customer';
    const address=resetReturnTo==='admin'?$('portalUsername')?.value:$('cxLoginId')?.value;
    $('customerAuthModal')?.classList.add('hidden');
    $('adminLoginModal')?.classList.add('hidden');
    const email=$('passwordResetEmail'); if(email) email.value=address?.trim()||'';
    const notice=$('passwordResetMessage');if(notice){notice.textContent='';notice.classList.add('hidden');}
    $('passwordResetSendBtn').disabled=false;
    $('passwordResetModal')?.classList.remove('hidden');
    email?.focus();
  };
  window.closePasswordResetModal=()=>{
    $('passwordResetModal')?.classList.add('hidden');
    if(resetReturnTo==='admin') $('adminLoginModal')?.classList.remove('hidden');
    else openCustomerAuthModal('login');
  };
  window.handlePasswordResetSubmit=async e=>{
    e.preventDefault();
    const notice=$('passwordResetMessage');const button=$('passwordResetSendBtn');
    const email=$('passwordResetEmail')?.value.trim()||'';
    if(button) button.disabled=true;
    try {
      await live.sendPasswordReset(email);
      if(notice){notice.textContent='If this email belongs to a Firebase account, a password-reset link will be sent. Check your inbox and spam folder. The link may expire.';notice.className='rounded-lg p-3 leading-relaxed bg-emerald-50 text-emerald-900';}
    } catch(err) {
      const code=err?.code||'';
      if(notice){
        // Firebase projects vary in enumeration-protection settings; avoid disclosing account existence.
        notice.textContent=(code==='auth/user-not-found'||code==='auth/email-already-in-use')
          ? 'If this email belongs to a Firebase account, a password-reset link will be sent.'
          : 'Could not request a reset email: '+(code==='auth/too-many-requests'?'Too many attempts. Please try again later.':textError(err));
        notice.className='rounded-lg p-3 leading-relaxed bg-amber-50 text-amber-900';
      }
    } finally {if(button) button.disabled=false;}
  };

  // --- Firebase sign-in replaces localStorage password and PIN authentication ---
  window.validateSessionPersistence=()=>{};
  window.startSessionCountdownTimer=()=>{};
  window.handleCustomerLoginSubmit=async e=>{
    e.preventDefault();
    try {
      await live.signIn($('cxLoginId').value,$('cxLoginPass').value);
      $('cxLoginPass').value='';closeCustomerAuthModal();
      // Auth-state handler will open the account-specific orders/cart automatically.
      alert('Signed in securely with Firebase.');
    }catch(err){alert('Login failed: '+textError(err));}
  };
  window.handleCustomerRegisterSubmit=async e=>{
    e.preventDefault();
    try {
      await live.register({name:$('cxRegName').value.trim(),phone:$('cxRegPhone').value.trim(),email:$('cxRegEmail').value.trim(),password:$('cxRegPass').value});
      $('cxRegPass').value='';closeCustomerAuthModal();
      alert('Customer account created securely in Firebase.');
    }catch(err){alert('Registration failed: '+textError(err));}
  };
  window.handlePortalLogin=async e=>{
    e.preventDefault();
    const errorEl=$('portalLoginError'); if(errorEl) errorEl.classList.add('hidden');
    try {
      await live.signIn($('portalUsername').value.trim(),$('portalPassword').value,true);
      $('portalPassword').value='';closeAdminLoginModal();openAdminDashboardModal();
    }catch(err) { alert('Staff login failed: '+textError(err)); if(errorEl){errorEl.textContent=textError(err);errorEl.classList.remove('hidden');} }
  };
  window.openAdminDashboardModal=(()=>{
    const original=window.openAdminDashboardModal;
    return ()=>{ if(!ensureAdmin()) return; original(); };
  })();
  window.logoutCurrentUser=async()=>{
    try {
      await live.signOut();
      // Update the UI immediately; don't depend on an asynchronous auth callback.
      // This is a UI reset only, not a database write.
      if(!live.auth?.currentUser) await live.applySession(null);
      closeAdminDashboardModal();closeCustomerProfileModal();closeAdminLoginModal();
      $('staffProfileModal')?.classList.add('hidden');
      syncStaffNavigation(false);
      live.setStatus('✓ Signed out. Your staff session has ended.','ok');
      return true;
    } catch(e) { alert('Logout failed: '+textError(e)); return false; }
  };
  window.openFirebaseSyncModal=()=>{
    const el=$('firebaseSyncModalStatus');
    if(el) el.textContent=canEditStore() ? 'Firebase authorized store administrator connected. No database secret is required.' : 'A verified Super Admin or Owner account is required for store settings.';
    $('firebaseSyncModal')?.classList.remove('hidden');
  };
  window.saveFirebaseSyncConfig=()=>alert('No database secret is required or accepted. Use Firebase email/password sign-in.');
  window.testFirebaseConnection=async()=>{
    try {
      if(!live.uid) throw Error('Sign in to Firebase first.');
      const snap=await live.db.ref('admins/'+live.uid).once('value');
      alert(snap.val()===true?'✓ Firebase verified your Super Admin access.':'Firebase account connected, but does not have administrator permission.');
    }catch(err){alert('Firebase check failed: '+textError(err));}
  };
  window.toggleAutoSync=()=>alert('Firebase catalog subscriptions are automatic whenever connected. Data is saved only after Firebase confirms; no fake local sync switch.');

  // --- Real-time account-specific cart and wishlist ---
  window.toggleWishlist=id=>{
    if(!products.some(p=>p.id===id))return;
    wishlist=wishlist.includes(id)?wishlist.filter(x=>x!==id):[...wishlist,id];
    live.saveWishlist();renderProducts();
  };
  window.addToCart=(id)=>{
    if(!live.catalogPublished) return alert('Products shown are previews. Please publish real inventory first.');
    const p=products.find(x=>x.id===id);
    if(!p || !p.stock) return alert('This product is unavailable.');
    if(config.maintenanceMode) return alert('Ordering is temporarily paused.');
    const existing=cart.find(x=>x.id===id);
    if(existing){if(existing.qty>=p.stock)return alert('Only '+p.stock+' available.');existing.qty++;}
    else cart.push({id:p.id,title:p.title,salePrice:p.salePrice,image:p.image,qty:1});
    updateCartUI(); live.saveCart({productId:id,title:p.title,action:existing?'quantity_increased':'added',qtyAfter:existing?.qty||1});toggleCart(true);
  };
  window.updateCartQty=(id,delta)=>{
    const existing=cart.find(x=>x.id===id);if(!existing)return;
    const stock=products.find(p=>p.id===id)?.stock||0;
    if(delta>0 && existing.qty>=stock) return alert('Maximum available stock reached.');
    const title=existing.title;
    existing.qty+=delta;
    const qtyAfter=Math.max(0,existing.qty);
    if(existing.qty<=0)cart=cart.filter(x=>x.id!==id);
    updateCartUI();live.saveCart({productId:id,title,action:qtyAfter===0?'removed':delta>0?'quantity_increased':'quantity_decreased',qtyAfter});
  };
  // Registered accounts stay optional; guests receive a temporary Firebase identity at order submission.
  const checkoutOriginal=window.startCheckout;
  window.startCheckout=()=>{
    if(!live.catalogPublished) return alert('Store cloud catalog is not yet published.');
    if(currentUser && ['admin','owner','manager'].includes(currentUser.role))
      return alert('Please log out of the staff account or use a private window for customer checkout.');
    checkoutOriginal();
  };
  // V28: request location only on customer action, never in the background.
  // Browser geolocation gives a GPS pin, NOT a verified postal address.
  let locationAttempt=0;
  const setLocationStatus=(msg)=>{const el=$('mqbLocationStatus');if(el)el.textContent=msg;};
  const updateMapPreview=(url)=>{
    const a=$('mqbLocationMapLink');if(!a)return;
    if(url){a.href=url;a.classList.remove('hidden');}else{a.href='#';a.classList.add('hidden');}
  };
  window.mqbClearLocation=()=>{
    locationAttempt++;
    if($('mqbLocationLink'))$('mqbLocationLink').value='';
    if($('mqbManualMapLink'))$('mqbManualMapLink').value='';
    updateMapPreview('');
    if($('mqbLocationButton'))$('mqbLocationButton').disabled=false;
    setLocationStatus('Location cleared. Enter or confirm your full delivery address and PIN code.');
  };
  // Reverse-geocode only after explicit click + browser permission; no passive tracking.
  // Limited OSM Nominatim public service: 1 request per click, no autocomplete.
  window.mqbUseCurrentLocation=()=>{
    const button=$('mqbLocationButton'),token=++locationAttempt;
    if(!window.isSecureContext){setLocationStatus('Location needs HTTPS. Open your published website, not a downloaded file.');return;}
    if(!navigator.geolocation){setLocationStatus('This browser does not provide location. Enter your address and six-digit PIN manually.');return;}
    if(button)button.disabled=true;
    setLocationStatus('Requesting device location permission… Turn on Location services and select Allow.');
    const done=(message)=>{if(token!==locationAttempt)return;if(button)button.disabled=false;setLocationStatus(message);};
    const success=async pos=>{
      if(token!==locationAttempt)return;
      const {latitude:lat,longitude:lon,accuracy}=pos.coords||{};
      if(!Number.isFinite(lat)||!Number.isFinite(lon)||Math.abs(lat)>90||Math.abs(lon)>180){done('Device location is invalid. Enter address manually.');return;}
      const mapUrl='https://www.google.com/maps?q='+lat.toFixed(6)+','+lon.toFixed(6);
      if($('mqbLocationLink'))$('mqbLocationLink').value=mapUrl;
      updateMapPreview(mapUrl);
      setLocationStatus('Location detected. Looking up your street, area, city and PIN code…');
      const ac=new AbortController();const timeout=setTimeout(()=>ac.abort(),12000);
      try{
        const url='https://nominatim.openstreetmap.org/reverse?format=jsonv2&addressdetails=1&zoom=18&accept-language=en&lat='+encodeURIComponent(lat.toFixed(6))+'&lon='+encodeURIComponent(lon.toFixed(6));
        const resp=await fetch(url,{signal:ac.signal,mode:'cors',headers:{'Accept':'application/json'}});
        if(!resp.ok)throw Error('Address service unavailable (HTTP '+resp.status+')');
        const result=await resp.json();if(token!==locationAttempt)return;
        const a=result?.address||{};
        const parts=[a.house_number,a.road||a.pedestrian||a.residential,a.suburb||a.neighbourhood||a.quarter||a.city_district||a.locality||a.ward,a.city||a.town||a.village||a.municipality||a.county||a.state_district,a.state].filter(Boolean);
        const address=Array.from(new Set(parts.map(String))).join(', ');
        const six=String(a.postcode||'').trim();
        const addressNode=$('chkAddress'),pinNode=$('chkPostalCode');
        if(addressNode&&address){
          const old=addressNode.value.trim();
          // Never erase a manually typed house/flat address.
          const prior=addressNode.dataset.autofilled||'';
          if(!old||old===prior){addressNode.value=address;addressNode.dataset.autofilled=address;}
          else if(!old.toLowerCase().includes(address.toLowerCase())){addressNode.value=old+', '+address;addressNode.dataset.autofilled='';}
          addressNode.dispatchEvent(new Event('input',{bubbles:true}));
        }
        const pinValid=/^[0-9]{6}$/.test(six)&&String(a.country_code||'').toLowerCase()==='in';
        if(pinNode&&pinValid){pinNode.value=six;pinNode.dispatchEvent(new Event('input',{bubbles:true}));}
        const accuracyNote=Number.isFinite(accuracy)&&accuracy>250?'Location is approximate ('+Math.round(accuracy)+' m). ':'';
        done(address||pinValid
          ?'✓ '+accuracyNote+(address?'Address filled. ':'')+(pinValid?'PIN '+six+' filled. ':'PIN not available; enter it manually. ')+ 'Confirm your house/flat number and all delivery details before ordering.'
          :'GPS found your position but the address lookup returned no usable address. Enter address and PIN manually.');
      }catch(error){
        done('GPS pin found, but address lookup failed or timed out. Check internet access and enter address and PIN manually.');
      }finally{clearTimeout(timeout);}
    };
    const fail=(err,retry)=>{
      if(token!==locationAttempt)return;
      const code=Number(err?.code)||0;
      if(retry&&(code===2||code===3)){setLocationStatus('Trying an alternative network location…');navigator.geolocation.getCurrentPosition(success,e=>fail(e,false),{enableHighAccuracy:false,timeout:12000,maximumAge:30000});return;}
      done(code===1?'Location permission denied. Enable Location for this site in your browser and device settings, then retry.'
        :code===3?'Location request timed out. Turn on device Location and try again, or type your address.'
        :'Unable to obtain device location. Desktop browsers may not provide accurate location. Enter address and PIN manually.');
    };
    try{navigator.geolocation.getCurrentPosition(success,e=>fail(e,true),{enableHighAccuracy:true,timeout:18000,maximumAge:0});}
    catch{done('Browser could not start location detection. Enter address manually.');}
  };
  const safeMapsLink=value=>{
    const raw=String(value||'').trim();if(!raw)return '';
    try{
      const u=new URL(raw);
      if(u.protocol!=='https:'||u.username||u.password||u.href.length>202)return '';
      const domain=u.hostname.toLowerCase();
      if(domain==='maps.app.goo.gl'||domain==='goo.gl'&&u.pathname.startsWith('/maps/')||
         (domain==='google.com'||domain==='www.google.com'||domain==='maps.google.com')&&
            (u.pathname.startsWith('/maps')||u.pathname==='/maps'||domain==='maps.google.com'))return u.href;
    }catch{}
    return '';
  };
  const ensureGuestIdentity=async()=>{
    if(!live.auth)throw Error('Firebase is unavailable; try again when online.');
    const authUser=live.auth.currentUser;
    if(authUser && !authUser.isAnonymous) {
      if(currentUser?.role!=='customer')throw Error('Log out of the staff session before ordering as a guest.');
      return;
    }
    if(!authUser){
      const result=await live.auth.signInAnonymously();
      // Wait for auth state before writing, so the request is stored under the correct UID.
      if(live.uid!==result.user.uid || currentUser?.role!=='guest') await live.applySession(result.user);
    } else if(live.uid!==authUser.uid || currentUser?.role!=='guest')await live.applySession(authUser);
  };
  // V26.1: Show a customer-friendly, non-success checkout error. Firebase Auth
  // Anonymous provider must be enabled in the console separately; this JS
  // deliberately does NOT bypass database security or store an unsaved order.
  function showCheckoutSaveProblem(error){
    const rawCode=String(error?.code||'').toLowerCase();
    const rawMessage=String(error?.message||'').toLowerCase();
    const authDisabled=['auth/admin-restricted-operation','auth/operation-not-allowed'].includes(rawCode)
      || /admin-restricted-operation|anonymous (sign.?in|authentication).*not enabled/.test(rawMessage);
    const dbDenied=rawCode==='permission_denied'||/permission[_-]?denied/.test(rawMessage);
    const message=authDisabled
      ? 'Guest orders are temporarily unavailable. No order was saved or payment taken. Please contact our store through WhatsApp or sign in with an existing customer account. Our team needs to activate guest checkout.'
      : dbDenied
      ? 'Guest order could not be saved because its private database permission is not yet active. No order was saved or payment taken. Please contact our store through WhatsApp or sign in with an existing account.'
      : 'Your order request was not saved. No payment was taken. Please check your connection or contact our store. '+textError(error);
    const form=$('checkoutModal')?.querySelector('form');
    if(!form){alert(message);return;}
    let box=$('mqbCheckoutError');
    if(!box){
      box=document.createElement('div');box.id='mqbCheckoutError';
      box.setAttribute('role','alert');box.setAttribute('aria-live','assertive');
      box.style.cssText='border:1px solid #e9a9a0;border-radius:12px;padding:14px;background:#fff2f1;color:#8b2723;font-size:13px;line-height:1.55;';
      const submit=form.querySelector('button[type="submit"]');
      if(submit)form.insertBefore(box,submit);else form.appendChild(box);
    }
    box.textContent=message;box.hidden=false;box.scrollIntoView({block:'nearest',behavior:'smooth'});
  }
  function clearCheckoutSaveProblem(){const error=$('mqbCheckoutError');if(error){error.hidden=true;error.textContent='';}}
  window.handlePlaceOrder=async e=>{
    e.preventDefault();
    clearCheckoutSaveProblem();
    const contactEmail=String($('chkEmail')?.value||'').trim();
    const manualMapsRaw=String($('mqbManualMapLink')?.value||'').trim();
    const manualMapsUrl=safeMapsLink(manualMapsRaw);
    if(manualMapsRaw&&!manualMapsUrl)return alert('Please paste a valid short HTTPS Google Maps link (202 characters or less), or clear this optional field.');
    const gpsLink=manualMapsUrl||safeMapsLink($('mqbLocationLink')?.value||'');
    const manualNote=String($('chkDeliveryNote')?.value||'').trim();
    const form={customerName:$('chkName')?.value.trim()||'',customerPhone:$('chkPhone')?.value.trim()||'',
      customerEmail:live.auth?.currentUser?.email || contactEmail,
      address:(()=>{const house=String($('mqb30HouseFlat')?.value||'').trim(),street=String($('chkAddress')?.value||'').trim();return (house && !street.toLowerCase().startsWith(house.toLowerCase())?house+', ':'')+street;})().slice(0,600),postalCode:$('chkPostalCode')?.value.trim()||'',
      paymentMethod:document.querySelector('input[name="chkPaymentMethod"]:checked')?.value||'To be arranged',
      deliveryChoice:$('chkDeliveryChoice')?.value||'Standard delivery',
      // Keep the complete map URL inside the existing 240-char deliveryNote limit.
      deliveryNote:[manualNote.slice(0,Math.max(0,240-(gpsLink?'Location pin: '.length+gpsLink.length+3:0))),gpsLink?'Location pin: '+gpsLink:''].filter(Boolean).join(' | ').slice(0,240)};
    if(!form.customerName||!form.customerPhone||!form.address||!form.postalCode) return alert('Please complete your shipping address.');
    if(contactEmail && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(contactEmail))return alert('Please enter a valid email, or leave it blank for guest checkout.');
    const btn=e.target.querySelector('button[type=submit]');if(btn)btn.disabled=true;
    try {
      await ensureGuestIdentity();
      const result=await live.sendOrder(form);
      updateCartUI();closeCheckoutModal();
      if($('successOrderIdDisplay'))$('successOrderIdDisplay').textContent=result.orderId+(result.paymentMethod==='Razorpay'?' · Payment Pending — pay online to confirm automatically':' · Pending owner confirmation');
      window.mqb34OnOrderCreated?.(result);
      const link=$('successWhatsAppOrderBtn');
      if(link) link.href='https://wa.me/91'+(config.whatsappPhone||'')+'?text='+encodeURIComponent(result.paymentMethod==='Razorpay'
        ?'Assalamu Alaikum, I placed Razorpay order '+result.orderId+'. Payment is pending until Razorpay verifies a successful transaction.'
        :'Assalamu Alaikum, I submitted order request '+result.orderId+'. Please confirm availability and shipping.');
      $('orderSuccessModal')?.classList.remove('hidden');
      live.setStatus(result.paymentMethod==='Razorpay'
        ?'Order saved as Payment Pending. Complete Razorpay checkout to confirm automatically.'
        :'✓ Order request saved to Firebase. Await owner confirmation.','ok');
      if(result.paymentMethod==='Razorpay'){
        $('orderSuccessModal')?.classList.add('hidden');
        await window.mqb39StartCheckout?.(result);
      }
    }catch(err){showCheckoutSaveProblem(err);}
    finally{if(btn)btn.disabled=false;}
  };
  window.cancelCustomerOrder=()=>alert('Please contact the owner using WhatsApp to request cancellation. Changes require owner review.');
  // Invoice is generated ONLY from orders already authorized and read by Firebase.
  // A guessed order ID and phone number are not substitutes for signing in.
  const getAuthorizedOrder=(uid,key)=>{
    if(!currentUser || !live.uid) return null;
    const admin=isAdmin();
    const item=orders.find(o=>(o.__uid===uid || (admin && uid==='POS' && o.channel==='Showroom POS'))&&o.__key===key);
    if(!item) return null;
    if(!admin && !(['customer','guest'].includes(currentUser.role) && uid===live.uid))return null;
    return item;
  };
  window.downloadOrderInvoice=(uid,key)=>{
    const o=getAuthorizedOrder(uid,key);
    if(!o) return alert('Order not found in your account, or access is not permitted. Sign in first.');
    if(!window.MQBInvoicePDF?.saveInvoice)return alert('PDF generator unavailable. Refresh the website and try again.');
    const profile=isAdmin()?(live.profiles?.[uid]||{}):(currentUser||{});
    try{MQBInvoicePDF.saveInvoice({order:o,shop:config,profile});}
    catch(error){alert('Invoice download failed: '+textError(error));}
  };
  window.handlePublicInvoiceLookup=event=>{
    event.preventDefault();
    if(!live.uid)return alert('Sign in, or use the same device and browser as your guest order, to access its invoice.');
    const id=String($('lookupOrderId')?.value||'').trim().toUpperCase();
    const phone=String($('lookupPhone')?.value||'').replace(/\D/g,'');
    const matches=orders.filter(o=>String(o.orderId||'').toUpperCase()===id
      && (isAdmin() || (o.__uid===live.uid && String(o.customerPhone||'').replace(/\D/g,'').endsWith(phone))));
    if(!matches.length)return alert('No matching order is accessible in your signed-in account.');
    if(!isAdmin() && phone.length<10)return alert('Enter your complete registered order phone number.');
    window.downloadOrderInvoice(matches[0].__uid,matches[0].__key);
  };
  window.prepareAndPrintInvoice=(id)=>{
    const o=orders.find(x=>x.orderId===id);
    if(o?.__key && (o.__uid || (isAdmin() && o.channel==='Showroom POS')))return window.downloadOrderInvoice(o.__uid||'POS',o.__key);
    alert('Only signed-in orders stored in Firebase can be downloaded here.');
  };
  // Tracking uses only records already authorized by Firebase for the signed-in user.
  const shippingCard=o=>{
    const s=shipmentFor(o);
    const tracking=s.trackingUrl || (s.trackingNumber && /india post/i.test(s.carrier||o.courierName||'India Post') ? 'https://www.indiapost.gov.in/_layouts/15/dop.portal.tracking/trackconsignment.aspx' : '');
    const eta=s.eta || window.mqb42DefaultEta?.(o) || '';
    return `<div class="mt-2 p-2 bg-emerald-50 border border-emerald-100 rounded-lg space-y-1">
      <p><strong>Courier:</strong> ${esc(s.carrier||'Not assigned')}</p>
      <p><strong>AWB / Tracking:</strong> ${esc(s.trackingNumber||'Awaiting dispatch')}</p>
      ${s.dispatchDate?`<p><strong>Dispatched:</strong> ${esc(s.dispatchDate)}</p>`:''}
      ${eta?`<p><strong>Target delivery date:</strong> ${esc(eta)}</p>`:''}
      <p><strong>Delivery target:</strong> Within 7 calendar days after confirmation, subject to India Post serviceability.</p>
      ${s.deliveredDate?`<p><strong>Delivered:</strong> ${esc(s.deliveredDate)}</p>`:''}
      ${s.notes?`<p><strong>Shipping note:</strong> ${esc(s.notes)}</p>`:''}
      ${tracking && s.trackingNumber?`<p><a href="${esc(tracking)}" target="_blank" rel="noopener noreferrer" class="text-emerald-800 font-bold underline underline-offset-2">Track on official courier website ↗</a> · Consignment: <strong>${esc(s.trackingNumber)}</strong></p>`:''}
    </div>`;
  };
  window.trackOrderById=()=>{
    const id=$('trackInputId')?.value.trim().toUpperCase()||'';const node=$('trackingResultBox');if(!node)return;
    const found=orders.find(x=>String(x.orderId||'').toUpperCase()===id);
    node.classList.remove('hidden');
    node.innerHTML=found?`<p><strong>Order:</strong> ${esc(found.orderId)}</p><p><strong>Status:</strong> ${esc(found.status||'Requested')}</p>${shippingCard(found)}`
      :'No matching order in your authorized account. Sign in to view tracking details.';
  };
  window.renderCustProfileOrders=()=>{
    if(!currentUser||currentUser.role!=='customer')return;
    const node=$('custOrderList');if(!node)return;
    const own=orders.filter(o=>o.__uid===live.uid);
    const count=$('custOrderCount');if(count)count.textContent=own.length+' order'+(own.length===1?'':'s')+' in your account';
    node.innerHTML=own.length?own.map(o=>{
      const items=Array.isArray(o.items)?o.items:[];
      return `<article data-mqb38-uid="${esc(o.__uid||'')}" data-mqb38-key="${esc(o.__key||'')}" class="p-3 border rounded-lg bg-brand-sand/50 text-xs space-y-2">
        <div class="flex flex-wrap justify-between gap-2"><strong>${esc(o.orderId||o.__key)}</strong><span>${esc(o.status||'Requested')}</span></div>
        <p><strong>Date:</strong> ${esc(o.date?new Date(o.date).toLocaleString('en-IN'):'Not recorded')} · <strong>Estimate:</strong> INR ${price(o.total).toLocaleString('en-IN')}</p>
        <p><strong>Products:</strong> ${esc(items.map(i=>`${i.title||'Item'} × ${i.qty||0}`).join(', ')||'No item details')}</p>
        <p><strong>Payment choice:</strong> ${esc(o.paymentMethod||'Not recorded')} · <strong>Status:</strong> ${esc(o.paymentStatus==='verified'?(o.paymentMethod==='Razorpay'?'Paid — Razorpay verified':'Received and manually verified'):o.paymentMethod==='Razorpay'?'Payment Pending — retry available':'Unverified / awaiting confirmation')} · <strong>Delivery:</strong> ${esc(o.deliveryChoice||'Standard')}</p>
        ${o.paymentStatus==='verified'?`<p class="text-emerald-800">Verified payment: INR ${price(o.paymentVerification?.verifiedAmount).toLocaleString('en-IN')} — ${esc(o.paymentVerification?.method||'manual')}</p>`:''}
        ${shippingCard(o)}
        ${o.paymentMethod==='Manual UPI'&&price(o.paymentRequest?.amount)>0&&o.paymentStatus!=='verified'&&live.publicPayment?.qrImage?`<button type="button" class="mqb29-pay-order bg-emerald-800 text-white px-3 py-2 rounded-lg font-bold w-full">UPI Pay Now / Scan QR · Submit payment details</button>`:''}
        ${o.paymentMethod==='Razorpay' && o.paymentStatus==='verified' && o.__key?`<a class="inline-block border border-emerald-800 text-emerald-900 rounded-lg px-3 py-2 font-bold" href="payment-success.html?orderKey=${esc(encodeURIComponent(o.__key))}">View secure Razorpay payment receipt</a>`:''}
        <button type="button" class="customer-invoice-download px-3 py-2 bg-brand-darkgreen text-white font-bold rounded-lg">Download Order Invoice (PDF)</button>
      </article>`;
    }).join(''):'<p class="text-xs text-neutral-500">No previous orders in this account yet.</p>';
    node.querySelectorAll('.mqb29-pay-order').forEach(el=>{const i=Array.prototype.indexOf.call(node.children,el.closest('article'));el.addEventListener('click',()=>mqb29OpenPay(own[i].__uid,own[i].__key));});
    node.querySelectorAll('.customer-invoice-download').forEach((el,index)=>el.addEventListener('click',()=>{
      const o=own[index];window.downloadOrderInvoice(o.__uid,o.__key);
    }));
  };

  // --- Verified owner edit controls. Never write unconfirmed changes. ---
  window.handleProductFormSubmit=async e=>{
    e.preventDefault();if(!ensureStoreEditor())return;
    const id=$('editProductId')?.value.trim()||live.db.ref('catalog').push().key;
    const before=products.find(p=>p.id===id);
    const input={...before,id,title:$('editProductTitle')?.value.trim(),
      category:$('editProductCategory')?.value,stock:Number($('editProductStock')?.value),
      salePrice:Number($('editProductSalePrice')?.value),
      image:window.MQBLocalProductMedia?.resolve('image',$('editProductImage')?.value.trim()||'',before?.image)||$('editProductImage')?.value.trim()||'',
      color:$('editProductColor')?.value.trim()||'',desc:$('editProductDescription')?.value.trim()||'',
      image2:window.MQBLocalProductMedia?.resolve('image2',$('editProductImage2')?.value.trim()||'',before?.image2)||$('editProductImage2')?.value.trim()||'',
      gifUrl:$('editProductGifUrl')?.value.trim()||'',
      active:$('editProductActive')?.checked!==false};
    try { await live.saveProduct(input);closeProductEditModal();alert('Product saved and synchronized across devices.'); }
    catch(err) {alert('Product NOT saved: '+textError(err));}
  };
  window.updateOrderStatus=async (orderId,status)=>{
    if(!ensureAdmin())return;
    const o=orders.find(x=>x.orderId===orderId);
    if(!o?.__uid||!o?.__key) return alert('This order cannot be modified from the cloud dashboard.');
    if(blockPendingRazorpayStatus(o,status))return alert('Razorpay order is Payment Pending. Only the verified payment backend can confirm it.');
    if(REQUIRES_DISPATCH_PAYMENT.includes(status)&&needsUpiVerification(o))return alert('Manual UPI receipt is not verified. Do not dispatch this order before bank confirmation.');
    try {await live.db.ref('orderRequests/'+o.__uid+'/'+o.__key+'/status').set(status);live.setStatus('✓ Order status saved to Firebase','ok');logStaffActivity('order_status','Order '+String(orderId).slice(0,70)+' to '+String(status).slice(0,35));window.mqb41OfferWhatsAppStatus?.({...o,status});}
    catch(err){alert('Order status NOT saved: '+textError(err));}
  };
  window.resetAllSalesToZero=async()=>{
    if(!ensureSuperAdmin())return;
    if(!confirm('Reset the displayed sales baseline? This NEVER deletes orders, payments or records.'))return;
    try {await live.db.ref('adminControls/salesResetAt').set(firebase.database.ServerValue.TIMESTAMP);
      live.salesResetAt=Date.now();updateAnalytics();await logStaffActivity('sales_summary_reset','Sales dashboard baseline moved; records preserved');
      alert('Sales display baseline reset. All historic sales and orders remain saved.');}
    catch(err){alert('Sales display reset failed: '+textError(err));}
  };
  window.updateAnalytics=()=>{
    // Order requests do not count as revenue; only entered POS sales are reported.
    const completed=orders.filter(o=>o.channel==='Showroom POS' && new Date(o.date).getTime()>=live.salesResetAt);
    const revenue=completed.reduce((sum,o)=>sum+price(o.total),0);
    for(const id of ['anaTotalRevenue','hubTotalRevenue']) if($(id))$(id).textContent=formatPrice(revenue);
    for(const id of ['anaTotalOrders','hubTotalOrders']) if($(id))$(id).textContent=orders.length;
  };
  // Owner order editor: update only the shipping-related fields, never overwrite the order.
  let editingShippingRef=null;
  const statusNotice=(message,error=false)=>{
    const el=$('shippingSaveMessage');if(!el)return;
    el.textContent=message;el.className='rounded-lg p-2 '+(error?'bg-red-50 text-red-800':'bg-emerald-50 text-emerald-800');
  };
  window.openOrderShippingModal=(uid,key)=>{
    if(!ensureAdmin())return;
    const record=orders.find(o=>o.__uid===uid&&o.__key===key);
    if(!record)return alert('Order not found. Refresh the dashboard.');
    editingShippingRef={uid,key};
    const s=shipmentFor(record);
    $('shippingOrderSummary').textContent='Order '+(record.orderId||key)+' · '+(record.customerName||'Customer');
    for(const [field,val] of Object.entries({shippingCarrier:s.carrier&&s.carrier!=='Not assigned'?s.carrier:'India Post',
      shippingAwb:s.trackingNumber,shippingTrackingUrl:s.trackingUrl||window.MQB42_INDIA_POST_URL||'',
      shippingDispatchDate:s.dispatchDate,shippingEta:s.eta||window.mqb42DefaultEta?.(record)||'',shippingDeliveredDate:s.deliveredDate,shippingNotes:s.notes})){
      const input=$(field);if(input)input.value=val;
    }
    const status=$('shippingOrderStatus');if(status){
      const orderStatus=String(record.status||'Requested');
      if(!SHIP_STATUSES.includes(orderStatus)){
        const opt=document.createElement('option');opt.value=orderStatus;opt.textContent=orderStatus;status.appendChild(opt);
      }
      status.value=orderStatus;
    }
    $('shippingSaveMessage')?.classList.add('hidden');
    $('orderShippingModal')?.classList.remove('hidden');
  };
  window.closeOrderShippingModal=()=>{
    $('orderShippingModal')?.classList.add('hidden');editingShippingRef=null;
  };
  window.saveShippingDetails=async e=>{
    e.preventDefault();
    if(!ensureAdmin()||!editingShippingRef)return;
    const {uid,key}=editingShippingRef;
    if(!orders.some(o=>o.__uid===uid&&o.__key===key)) return statusNotice('Order not found or no longer available.',true);
    const requestedCarrier=$('shippingCarrier')?.value.trim()||'India Post';
    const isIndiaPost=/^india post$/i.test(requestedCarrier);
    const rawUrl=isIndiaPost ? String(window.MQB42_INDIA_POST_URL||'https://www.indiapost.gov.in/_layouts/15/dop.portal.tracking/trackconsignment.aspx') : ($('shippingTrackingUrl')?.value.trim()||'');
    const trackingUrl=safeTrackingUrl(rawUrl);
    if(rawUrl&&!trackingUrl)return statusNotice('Enter a valid HTTPS link from the courier website.',true);
    const newStatus=$('shippingOrderStatus')?.value||'Requested';
    const existing=orders.find(o=>o.__uid===uid&&o.__key===key);
    if(blockPendingRazorpayStatus(existing,newStatus))return alert('Razorpay order is Payment Pending. Wait for captured-payment confirmation.');
    if(REQUIRES_DISPATCH_PAYMENT.includes(newStatus) && needsUpiVerification(existing))
      return statusNotice('Manual UPI payment is not verified. Confirm bank credit before dispatching.',true);
    if(!SHIP_STATUSES.includes(newStatus) && !orders.some(o=>o.__uid===uid&&o.__key===key&&o.status===newStatus))
      return statusNotice('Select a valid order status.',true);
    const carrier=requestedCarrier.slice(0,100);
    const trackingNumber=$('shippingAwb')?.value.trim().slice(0,120)||'';
    if(/[\r\n\x00-\x1f]/.test(carrier+trackingNumber)) return statusNotice('Remove line breaks or special control characters.',true);
    const date=(id)=>{const value=$(id)?.value||'';return /^\d{4}-\d{2}-\d{2}$/.test(value)?value:'';};
    const shipping={
      carrier,trackingNumber,trackingUrl,
      dispatchDate:date('shippingDispatchDate'),eta:date('shippingEta')||window.mqb42DefaultEta?.(existing)||'',
      deliveredDate:date('shippingDeliveredDate'),notes:($('shippingNotes')?.value||'').trim().slice(0,500),
      updatedAt:firebase.database.ServerValue.TIMESTAMP,
      updatedBy:live.uid
    };
    const button=$('saveShippingBtn');if(button)button.disabled=true;
    try {
      // Multipath update preserves customer address, items, totals, order ID and all other data.
      await live.db.ref('orderRequests/'+uid+'/'+key).update({
        shipping, courierName:carrier||'Not assigned', awb:trackingNumber, trackingUrl, status:newStatus
      });
      statusNotice('Shipping and tracking details saved to Firebase. Customer devices will refresh automatically.');
      live.setStatus('✓ Order shipping details saved in Firebase','ok');
      mqb31BestEffortNote(uid,key,'Shipping','Saved shipping / courier details: '+(carrier||'Unassigned')+', status '+newStatus+'.');
      logStaffActivity('shipping_save','Order '+(existing.orderId||key)+' · '+newStatus+' · '+carrier);
    }catch(err){statusNotice('Shipping details NOT saved: '+textError(err),true);}
    finally{if(button)button.disabled=false;}
  };
  window.clearShippingDetails=()=>{
    if(!ensureAdmin()||!editingShippingRef)return;
    if(!confirm('Clear the tracking fields in this editor? Press Save / Update Shipping to apply the changes to Firebase. The order itself will remain intact.'))return;
    for(const id of ['shippingCarrier','shippingAwb','shippingTrackingUrl','shippingDispatchDate','shippingEta','shippingDeliveredDate','shippingNotes']) if($(id))$(id).value='';
    statusNotice('Fields cleared locally. Click Save / Update Shipping to save the change.');
  };
  // Admin search includes Firebase profile data and all historic customer orders.
  let selectedAdminCustomerUID='';
  const adminQuery=()=>String($('adminOrderHistorySearch')?.value||'').trim().toLowerCase();
  const adminOrderMatches=(o,q)=>{
    if(selectedAdminCustomerUID && o.__uid!==selectedAdminCustomerUID) return false;
    if(!q)return true;
    const p=live.profiles?.[o.__uid]||{};
    const fields=[o.orderId,o.__key,o.__uid,o.customerName,o.customerPhone,o.customerEmail,o.email,
      o.status,o.channel,p.name,p.phone,p.email];
    return fields.some(field=>String(field??'').toLowerCase().includes(q));
  };
  // Manual payment controls are restricted to the verified Super Admin;
  // the *published database rules* are the actual security enforcement boundary.
  let paymentEditingRef=null;
  const paymentNotice=(message,error=false)=>{
    const el=$('paymentSaveMessage');if(!el)return;
    el.textContent=message;el.className='rounded-lg p-2 '+(error?'bg-red-100 text-red-800':'bg-emerald-100 text-emerald-900');
  };
  window.openOrderPaymentModal=(uid,key)=>{
    if(!ensureSuperAdmin())return;
    const order=orders.find(o=>o.__uid===uid&&o.__key===key);
    if(!order)return alert('Order not found. Refresh and try again.');
    if(order.paymentMethod==='Razorpay')return alert('Razorpay payment is verified only by the payment backend. Manual verification is not permitted.');
    paymentEditingRef={uid,key};
    $('paymentOrderSummary').textContent='Order '+(order.orderId||key)+' · '+(order.customerName||'Customer')+
      ' · Customer requested '+(order.paymentMethod||'Unspecified')+
      ' · Browser estimate INR '+price(order.total).toLocaleString('en-IN')+
      ' (NOT a verified final price)';
    const verified=order.paymentVerification||{};
    $('paymentMethodVerified').value=verified.method || (order.paymentMethod==='COD'?'COD':'Manual UPI');
    $('paymentVerifiedAmount').value=verified.verifiedAmount ?? '';
    $('paymentUtr').value=verified.utr||'';
    $('paymentAdminNote').value='';
    $('paymentReceivedChecked').checked=false;
    $('paymentSaveMessage')?.classList.add('hidden');
    $('orderPaymentModal')?.classList.remove('hidden');
  };
  window.closeOrderPaymentModal=()=>{paymentEditingRef=null;$('orderPaymentModal')?.classList.add('hidden');};
  window.saveManualPaymentVerification=async e=>{
    e.preventDefault();
    if(!ensureSuperAdmin()||!paymentEditingRef)return;
    const {uid,key}=paymentEditingRef;
    const order=orders.find(o=>o.__uid===uid&&o.__key===key);
    if(!order)return paymentNotice('Order no longer found. Refresh the dashboard.',true);
    if(order.paymentMethod==='Razorpay')return paymentNotice('Only the Razorpay backend can verify this payment.',true);
    const method=$('paymentMethodVerified')?.value;
    if(!['COD','Manual UPI'].includes(method))return paymentNotice('Choose a supported payment method.',true);
    const verifiedAmount=Number($('paymentVerifiedAmount')?.value);
    if(!Number.isFinite(verifiedAmount)||verifiedAmount<=0||verifiedAmount>99999999||Math.round(verifiedAmount*100)/100!==verifiedAmount)
      return paymentNotice('Enter a positive amount in INR (up to two decimals).',true);
    const utr=$('paymentUtr')?.value.trim().slice(0,64)||'';
    if(method==='Manual UPI'&&!/^[a-zA-Z0-9\/-]{6,64}$/.test(utr))
      return paymentNotice('For UPI, enter the 6–64-character bank transaction reference/UTR.',true);
    if(!$('paymentReceivedChecked')?.checked)
      return paymentNotice('You must independently verify the receipt and confirm the checkbox.',true);
    const note=$('paymentAdminNote')?.value.trim().slice(0,240)||'';
    const button=$('paymentVerifyBtn');if(button)button.disabled=true;
    try {
      const recordRef=live.db.ref('orderRequests/'+uid+'/'+key);
      const paymentVerification={
        method,verifiedAmount,utr:method==='Manual UPI'?utr:'',
        verifiedAt:firebase.database.ServerValue.TIMESTAMP,
        verifiedBy:live.uid,
        note
      };
      const auditKey=recordRef.child('paymentAudit').push().key;
      await recordRef.update({paymentStatus:'verified',paymentVerification,
        ['paymentAudit/'+auditKey]:{event:'verified',method,amount:verifiedAmount,by:live.uid,
          at:firebase.database.ServerValue.TIMESTAMP}});
      paymentNotice('Payment manually verified and saved. Customer account will update.');
      live.setStatus('✓ Verified payment saved to Firebase','ok');
      mqb31BestEffortNote(uid,key,'Payment follow-up','Super Admin recorded manually verified '+method+' receipt, ₹'+verifiedAmount.toFixed(2)+'. Actual bank/cash verification was attested.');
      logStaffActivity('payment_verification','Order '+(order.orderId||key)+' · '+method+' · bank checked');
    } catch(err) {paymentNotice('Payment verification NOT saved: '+textError(err),true);}
    finally{if(button)button.disabled=false;}
  };
  window.resetManualPaymentVerification=async()=>{
    if(!ensureSuperAdmin()||!paymentEditingRef)return;
    const {uid,key}=paymentEditingRef;
    const order=orders.find(o=>o.__uid===uid&&o.__key===key);
    if(order?.paymentMethod==='Razorpay')return paymentNotice('Razorpay verification cannot be reversed in the manual payment editor.',true);
    if(!confirm('Revert this order to UNVERIFIED? This does not issue a refund or reverse a bank transfer. The old verification remains recorded for audit.'))return;
    try {
      const recordRef=live.db.ref('orderRequests/'+uid+'/'+key);
      const auditKey=recordRef.child('paymentAudit').push().key;
      await recordRef.update({paymentStatus:'unverified',
        ['paymentAudit/'+auditKey]:{event:'reverted_to_unverified',by:live.uid,at:firebase.database.ServerValue.TIMESTAMP}});
      paymentNotice('Payment marked unverified. Existing verification record retained for audit; confirm funds separately.');
      mqb31BestEffortNote(uid,key,'Payment follow-up','Super Admin reverted payment to unverified; previous audit preserved.');
      logStaffActivity('payment_reset','Order key '+String(key).slice(0,70)+' returned to unverified');
    }catch(err){paymentNotice('Could not revert: '+textError(err),true);}
  };
  // V31: Private notes and reversible staff-only archive markers.
  // Rules enforce write access to /adminData: existing customers and managers cannot read it.
  const mqb31IsTest=o=>o?.testOrder===true || /(?:^|[^a-z])test\s+order(?:[^a-z]|$)|do\s+not\s+(?:ship|dispatch|collect\s+payment)/i.test(
    [o?.deliveryNote,o?.paymentRequest?.note,o?.internalTestNote].filter(Boolean).join(' '));
  const mqb31Archived=o=>!!(o?.__uid&&o?.__key&&live.orderArchive?.[o.__uid]?.[o.__key]?.archived===true);
  const mqb31Eligible=o=>!!(o?.__uid&&o?.__key&&o.channel!=='Showroom POS' &&
    (String(o.status||'')==='Cancelled'||mqb31IsTest(o)) && o.paymentStatus!=='verified' &&
    !['Shipped','In Transit','Out for Delivery','Delivered'].includes(String(o.status||'')));
  const mqb31Notes=o=>Object.values(live.orderNotes?.[o.__uid]?.[o.__key]||{})
    .filter(v=>v&&typeof v==='object'&&typeof v.text==='string')
    .sort((a,b)=>Number(a.at||0)-Number(b.at||0)).slice(-40);
  const mqb31Valid= (uid,key)=>typeof uid==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(uid) &&
    typeof key==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(key);
  async function mqb31WriteNote(uid,key,type,text){
    if(!canEditStore()||!mqb31Valid(uid,key))throw Error('Authorized owner/admin and valid order are required.');
    if(!orders.some(o=>o.__uid===uid&&o.__key===key))throw Error('Order is not available.');
    const body=String(text||'').trim().slice(0,600);if(!body)throw Error('Enter a note before saving.');
    const allowed=['General update','Customer contact','Payment follow-up','Packing','Shipping','Status change','Amount approval','Archive','Restore'];
    if(!allowed.includes(type))throw Error('Invalid note category.');
    await live.db.ref('adminData/orderNotes/'+uid+'/'+key).push({type,text:body,
      byUid:live.uid,byName:String(currentUser?.name||'Store staff').slice(0,90),at:firebase.database.ServerValue.TIMESTAMP});
  }
  const mqb31BestEffortNote=(uid,key,type,text)=>{if(canEditStore())mqb31WriteNote(uid,key,type,text).catch(e=>console.warn('Action saved, but staff note failed:',e?.code||e?.message));};
  window.mqb31SaveNote=async(button,uid,key)=>{
    if(!ensureStoreEditor()||!mqb31Valid(uid,key))return;
    const panel=button?.closest('.mqb31-notes');if(!panel)return;
    const field=panel.querySelector('textarea'),type=panel.querySelector('select'),notice=panel.querySelector('.mqb31-note-message');
    const value=String(field?.value||'').trim();if(value.length<3||value.length>600){if(notice)notice.textContent='Enter 3–600 characters.';return;}
    button.disabled=true;
    try{await mqb31WriteNote(uid,key,type?.value||'General update',value);
      if(notice)notice.textContent='✓ Note saved privately.';if(field)field.value='';
      logStaffActivity('order_note','Order '+String(orderRef(uid,key)?.orderId||key).slice(0,80));
    }catch(e){if(notice)notice.textContent='Not saved: '+textError(e);}
    finally{button.disabled=false;}
  };
  window.mqb31ArchiveOrder=async(uid,key,restore=false)=>{
    if(!ensureStoreEditor()||!mqb31Valid(uid,key))return;
    const o=orders.find(x=>x.__uid===uid&&x.__key===key);
    if(!o)return alert('Order not found. Refresh the dashboard.');
    if(restore){if(!mqb31Archived(o))return;}
    else if(!(mqb31Eligible(o) || (isSuperAdmin() && o.status==='Cancelled' && o.channel!=='Showroom POS')))
      return alert('Only Super Admin can remove any cancelled order from the operational list. Owners can archive eligible unpaid test/cancelled orders.');
    const action=restore?'RESTORE':'ARCHIVE';
    if(!confirm(action+' '+(o.orderId||key)+' from the staff order list?\n\nThis hides the record from active staff orders only. It NEVER deletes customer history, invoices, payment records or audit logs.'))return;
    const path='adminData/orderArchive/'+uid+'/'+key;
    try{
      if(restore)await live.db.ref(path).remove();
      else await live.db.ref(path).set({archived:true,byUid:live.uid,
        reason:o.status==='Cancelled'?'Cancelled order':'Marked test order',at:firebase.database.ServerValue.TIMESTAMP});
      mqb31BestEffortNote(uid,key,restore?'Restore':'Archive',action+' from operational staff view. Customer and financial history retained.');
      logStaffActivity('history_control',action+' order '+String(o.orderId||key).slice(0,100));
    }catch(e){alert('Could not update order archive: '+textError(e));}
  };
  window.searchAdminOrderHistory=()=>{if(ensureAdmin()) renderAdminOrders();};
  window.clearAdminOrderHistorySearch=()=>{
    if(!ensureAdmin())return;
    selectedAdminCustomerUID='';if($('adminOrderHistorySearch'))$('adminOrderHistorySearch').value='';
    for(const id of ['mqb31StatusFilter','mqb31PaymentFilter','mqb31TypeFilter'])if($(id))$(id).value='';
    if($('mqb31ArchiveFilter'))$('mqb31ArchiveFilter').value='active';if($('mqb31SortFilter'))$('mqb31SortFilter').value='latest';
    mqb40OrderGroup='pending';for(const id of ['mqb40DateFrom','mqb40DateTo'])if($(id))$(id).value='';renderAdminOrders();
  };
  // V40: category and date filters operate on verified staff-visible orders only.
  let mqb40OrderGroup='pending';
  const mqb40GroupOf=o=>{
    const s=String(o?.status||'Requested');
    if(s==='Cancelled')return 'cancelled';
    if(s==='Delivered')return 'delivered';
    if(s==='Confirmed')return 'confirmed';
    if(['Requested','Payment Pending'].includes(s))return 'pending';
    return 'inprogress';
  };
  window.mqb40SetOrderGroup=group=>{
    if(!ensureAdmin()||!['pending','confirmed','inprogress','delivered','cancelled','all'].includes(group))return;
    mqb40OrderGroup=group;
    if($('mqb31StatusFilter'))$('mqb31StatusFilter').value='';
    renderAdminOrders();
  };
  window.mqb40StatusFilterChanged=()=>{if(!ensureAdmin())return;mqb40OrderGroup='all';renderAdminOrders();};
  window.mqb40ClearDates=()=>{
    if(!ensureAdmin())return;
    for(const id of ['mqb40DateFrom','mqb40DateTo'])if($(id))$(id).value='';
    renderAdminOrders();
  };
  window.showAdminCustomerOrders=uid=>{
    if(!ensureAdmin())return;
    selectedAdminCustomerUID=uid;mqb40OrderGroup='all';
    if($('adminOrderHistorySearch'))$('adminOrderHistorySearch').value='';
    switchAdminTab('orders');renderAdminOrders();
  };
  window.renderAdminOrders=()=>{
    const node=$('adminOrdersContainer');if(!node)return;
    if(!isAdmin()){node.textContent='Verified Super Admin sign-in required.';return;}
    let visible=orders.filter(o=>adminOrderMatches(o,adminQuery()));
    const statusFilter=$('mqb31StatusFilter')?.value||'';
    const paymentFilter=$('mqb31PaymentFilter')?.value||'';
    const typeFilter=$('mqb31TypeFilter')?.value||'';
    const archiveFilter=$('mqb31ArchiveFilter')?.value||'active';
    // Date only, in the browser's local calendar. Invalid/missing dates are excluded if date filtering is active.
    const from=$('mqb40DateFrom')?.value||'',to=$('mqb40DateTo')?.value||'';
    const dateKey=o=>{
      const parsed=new Date(o.date||0);
      if(!o.date||Number.isNaN(parsed.getTime()))return '';
      const y=parsed.getFullYear(),m=String(parsed.getMonth()+1).padStart(2,'0'),d=String(parsed.getDate()).padStart(2,'0');
      return `${y}-${m}-${d}`;
    };
    visible=visible.filter(o=>(mqb40OrderGroup==='all'||mqb40GroupOf(o)===mqb40OrderGroup) &&
      (!from||dateKey(o)>=from)&&(!to||dateKey(o)<=to) &&
      (!statusFilter||String(o.status||'')===statusFilter) &&
      (!paymentFilter||String(o.paymentStatus||'unverified')===paymentFilter) &&
      (!typeFilter||(typeFilter==='test'?mqb31IsTest(o):typeFilter==='cancelled'?o.status==='Cancelled':!mqb31IsTest(o)&&o.status!=='Cancelled')) &&
      (archiveFilter==='all'||(archiveFilter==='archived'?mqb31Archived(o):!mqb31Archived(o))));
    const groupBox=$('mqb40OrderGroups');
    if(groupBox){
      const activeOrders=orders.filter(o=>archiveFilter==='archived'?mqb31Archived(o):archiveFilter==='all'||!mqb31Archived(o));
      const counts={all:activeOrders.length,pending:0,confirmed:0,inprogress:0,delivered:0,cancelled:0};
      for(const o of activeOrders)counts[mqb40GroupOf(o)]++;
      groupBox.querySelectorAll('button[data-group]').forEach(btn=>{
        const group=btn.dataset.group;btn.classList.toggle('mqb40-active',group===mqb40OrderGroup);
        btn.setAttribute('aria-pressed',String(group===mqb40OrderGroup));
        const count=btn.querySelector('[data-count]');if(count)count.textContent=String(counts[group]||0);
      });
    }
    visible.sort((a,b)=>($('mqb31SortFilter')?.value==='oldest'?1:-1)*String(a.date||'').localeCompare(String(b.date||'')));
    const selectedName=live.profiles?.[selectedAdminCustomerUID]?.name||selectedAdminCustomerUID;
    const selected=$('adminHistoryFilterStatus');if(selected) selected.textContent=selectedAdminCustomerUID?'Customer filter: '+selectedName:'';
    const cutoff=isSuperAdmin()?0:Number(live.adminControls?.orderVisibleAfter)||0;
    visible=visible.filter(o=>!cutoff||((new Date(o.date).getTime()||0)>=cutoff));
    const counter=$('adminOrderHistoryCount');if(counter)counter.textContent=visible.length+' shown · '+orders.length+' total · '+orders.filter(mqb31Archived).length+' archived from staff view';
    node.innerHTML=visible.length?visible.map(o=>{
      const id=esc(o.orderId||o.__key||'');
      const choices=Array.from(new Set([...SHIP_STATUSES,String(o.status||'Requested')]))
        .map(s=>`<option value="${esc(s)}" ${o.status===s?'selected':''}>${esc(s)}</option>`).join('');
      const items=Array.isArray(o.items)?o.items:[];
      const s=shipmentFor(o);
      const profile=live.profiles?.[o.__uid]||{};
      return `<article data-mqb38-uid="${esc(o.__uid||'')}" data-mqb38-key="${esc(o.__key||'')}" class="p-3 border rounded-lg bg-white shadow-sm text-xs space-y-2">
        <div class="flex justify-between gap-2"><strong>${id}</strong><strong>${esc(o.status||'Requested')}</strong></div>
        <p><strong>Date:</strong> ${esc(o.date?new Date(o.date).toLocaleString('en-IN'):'Not recorded')}</p>
        <p><strong>Customer:</strong> ${esc(o.customerName||profile.name||'')} · ${esc(o.customerPhone||profile.phone||'')}</p>
        <p><strong>Email:</strong> ${esc(o.customerEmail||o.email||profile.email||'Not recorded')}</p>
        <p>${esc(items.map(i=>i.title+' (x'+i.qty+')').join(', '))}</p>
        <p class="text-amber-700 font-semibold">Estimated total INR ${price(o.total).toLocaleString('en-IN')} · Method ${esc(o.paymentMethod||'Not recorded')} · Payment ${esc(o.paymentStatus||'unverified')}</p>
        ${o.paymentStatus==='verified'?`<p class="text-emerald-800 font-semibold">${o.paymentMethod==='Razorpay'?'Razorpay captured — automatically verified':'Bank/COD receipt manually verified by Super Admin'}: INR ${price(o.paymentVerification?.verifiedAmount).toLocaleString('en-IN')}</p>`:''}
        <p>${esc(o.address||'')} ${esc(o.postalCode||'')} · ${esc(o.deliveryChoice||'')}</p>
        <div class="flex gap-2 items-center flex-wrap"><label for="ship-${esc(o.__key||id)}">Status</label>
        <select id="ship-${esc(o.__key||id)}" class="cloud-order-status border rounded p-2" ${o.__uid?'':'disabled'}>${choices}</select></div>
        <div class="bg-brand-sand border rounded p-2 space-y-1">
          <p><strong>Courier:</strong> ${esc(s.carrier||'Not assigned')} · <strong>AWB:</strong> ${esc(s.trackingNumber||'Not assigned')}</p>
          ${s.dispatchDate?`<p>Dispatched: ${esc(s.dispatchDate)}</p>`:''}
          ${(s.eta||window.mqb42DefaultEta?.(o))?`<p>7-day target: ${esc(s.eta||window.mqb42DefaultEta(o))}</p>`:''}
          ${s.trackingUrl?`<a href="${esc(s.trackingUrl)}" target="_blank" rel="noopener noreferrer" class="underline font-bold text-emerald-800">Open courier tracking</a>`:''}
        </div>
        <button type="button" class="cloud-download-invoice border border-emerald-700 text-emerald-900 px-4 py-2 rounded-lg font-bold w-full" ${o.__key?'':'disabled'}>Download Order Invoice (PDF)</button>
        ${o.__uid&&o.__key?`<div class="mqb34-staff-message-actions"><button type="button" class="mqb34-send-whatsapp" title="Opens WhatsApp with an order summary; you must press Send">💬 Send order details / status via WhatsApp</button><button type="button" class="mqb34-send-email" title="Opens your email app; you must press Send">✉️ Compose email order update</button></div>`:''}
        ${o.__uid&&o.__key?`<button type="button" class="cloud-download-shipping-label border border-teal-800 text-teal-900 px-4 py-2 rounded-lg font-bold w-full">Download Shipping Label (PDF · 4×6)</button>`:''}
        ${isSuperAdmin()&&o.__uid&&o.__key&&o.paymentMethod!=='Razorpay'?`<button type="button" class="cloud-verify-payment border border-blue-700 text-blue-900 px-4 py-2 rounded-lg font-bold w-full">Verify / Edit Manual Payment</button>`:''}
        ${canEditStore()&&o.__uid&&o.__key&&o.paymentMethod==='Manual UPI'?`<button type="button" class="mqb29-approve-amount border border-emerald-700 text-emerald-900 px-4 py-2 rounded-lg font-bold w-full">Confirm final UPI amount ${price(o.paymentRequest?.amount)?'(₹'+esc(price(o.paymentRequest.amount).toFixed(2))+')':''}</button>`:''}
        ${canEditStore()&&o.__uid&&o.__key&&o.paymentMethod==='Manual UPI'?`<button type="button" class="mqb29-view-proof border border-indigo-700 text-indigo-900 px-4 py-2 rounded-lg font-bold w-full">View customer payment submission</button>`:''}
        ${o.__uid&&o.__key?`<button type="button" class="cloud-edit-shipping bg-brand-darkgreen text-white px-4 py-2 rounded-lg font-bold w-full">Edit Shipping / Courier Tracking</button>`
          :'<p class="text-[10px] text-neutral-500">POS invoices and shipping need separate verified sales records.</p>'}
        ${o.__uid&&o.__key&&canEditStore()?`<details class="mqb31-notes" data-notes-order="${esc(o.__key)}"><summary>📝 Staff annotations &amp; action updates (${mqb31Notes(o).length})</summary>
          <div class="mqb31-note-list">${mqb31Notes(o).length?mqb31Notes(o).map(n=>`<div class="mqb31-note-row"><strong>${esc(n.type||'General update')} · ${esc(n.byName||'Staff')}</strong><small>${esc(n.at?new Date(Number(n.at)).toLocaleString('en-IN'):'Just now')}</small><p>${esc(n.text)}</p></div>`).join(''):'<p class="text-neutral-500">No staff notes yet.</p>'}</div>
          <label class="mqb31-note-label">Action type<select aria-label="Order note type"><option>General update</option><option>Customer contact</option><option>Payment follow-up</option><option>Packing</option><option>Shipping</option></select></label>
          <label class="mqb31-note-label">Add a private update<textarea maxlength="600" rows="2" placeholder="Example: Called customer; delivery preference confirmed. No payment collected."></textarea></label>
          <button type="button" class="mqb31-save-note">Save staff note</button><p class="mqb31-note-message" role="status" aria-live="polite"></p>
        </details>`:o.__uid&&o.__key?'<p class="text-[11px] text-neutral-500">Private staff notes: available to Super Admin and Owner.</p>':''}
        ${o.__uid&&o.__key&&canEditStore()?(mqb31Archived(o)?`<button type="button" class="mqb31-archive-toggle mqb31-restore">Restore to active staff orders</button>`:
          o.status==='Cancelled'&&isSuperAdmin()?`<button type="button" class="mqb31-archive-toggle mqb31-archive">Remove cancelled order from list (keep records)</button>`:
          mqb31Eligible(o)?`<button type="button" class="mqb31-archive-toggle mqb31-archive">Archive unpaid test / cancelled order</button>`:''):''}
        ${mqb31Archived(o)?'<p class="mqb31-archived-label">Archived from staff active orders — customer order and audit retained</p>':''}
        <p class="text-[10px] text-neutral-500">Non-tax order invoice, not payment proof. Courier booking and payment verification remain separate.</p>
      </article>`;
    }).join(''):'<p class="text-neutral-500 text-sm">No orders match this search.</p>';
    node.querySelectorAll('.mqb34-send-whatsapp, .mqb34-send-email').forEach(button=>{
      const record=visible[Array.prototype.indexOf.call(node.children,button.closest('article'))];
      button.addEventListener('click',()=>window.mqb34ComposeOrderUpdate?.(record,button.classList.contains('mqb34-send-whatsapp')?'whatsapp':'email'));
    });
    node.querySelectorAll('.mqb31-save-note').forEach(button=>{
      const record=visible[Array.prototype.indexOf.call(node.children,button.closest('article'))];
      button.addEventListener('click',()=>window.mqb31SaveNote(button,record.__uid,record.__key));
    });
    node.querySelectorAll('.mqb31-archive-toggle').forEach(button=>{
      const record=visible[Array.prototype.indexOf.call(node.children,button.closest('article'))];
      button.addEventListener('click',()=>window.mqb31ArchiveOrder(record.__uid,record.__key,button.classList.contains('mqb31-restore')));
    });
    node.querySelectorAll('.cloud-order-status').forEach((el,index)=>{
      const record=visible[index];el.addEventListener('change',async()=>{
        if(!ensureAdmin()||!record.__uid||!record.__key)return;
        if(blockPendingRazorpayStatus(record,el.value)){alert('Only the Razorpay backend can confirm a pending online-payment order.');renderAdminOrders();return;}
        if(REQUIRES_DISPATCH_PAYMENT.includes(el.value) && needsUpiVerification(record)){alert('Manual UPI receipt is not verified. Confirm bank credit first.');renderAdminOrders();return;}
        try {const before=record.status;await live.db.ref('orderRequests/'+record.__uid+'/'+record.__key+'/status').set(el.value);
          mqb31BestEffortNote(record.__uid,record.__key,'Status change',String(before||'Requested')+' → '+el.value);
          logStaffActivity('order_status','Order '+(record.orderId||record.__key)+' to '+el.value);
          window.mqb41OfferWhatsAppStatus?.({...record,status:el.value});} 
        catch(err){alert('Order status not saved: '+textError(err));renderAdminOrders();}
      });
    });
    node.querySelectorAll('.mqb29-approve-amount').forEach(el=>{const record=visible[Array.prototype.indexOf.call(node.children,el.closest('article'))];el.addEventListener('click',()=>mqb29OpenAmount(record.__uid,record.__key));});
    node.querySelectorAll('.mqb29-view-proof').forEach(el=>{const record=visible[Array.prototype.indexOf.call(node.children,el.closest('article'))];el.addEventListener('click',()=>mqb29ReviewProof(record.__uid,record.__key));});
    node.querySelectorAll('.cloud-edit-shipping').forEach(el=>{
      // Use data attribute/index from matching cards, not filtered positions: prevents wrong-order edits.
      const card=el.closest('article');const record=visible[Array.prototype.indexOf.call(node.children,card)];
      el.addEventListener('click',()=>openOrderShippingModal(record.__uid,record.__key));
    });
    node.querySelectorAll('.cloud-verify-payment').forEach(el=>{
      const card=el.closest('article');const record=visible[Array.prototype.indexOf.call(node.children,card)];
      el.addEventListener('click',()=>openOrderPaymentModal(record.__uid,record.__key));
    });
    node.querySelectorAll('.cloud-download-shipping-label').forEach(el=>{
      const card=el.closest('article');const record=visible[Array.prototype.indexOf.call(node.children,card)];
      el.addEventListener('click',()=>{
        if(!ensureAdmin()||!record?.__uid||!record?.__key)return;
        if(!window.MQBShippingLabelPDF)return alert('Shipping label PDF script did not load. Refresh the website.');
        const profile=live.profiles?.[record.__uid]||{};
        const fields=window.MQBShippingLabelPDF.fields({order:record,shop:config,profile});
        if(!fields.name||!fields.phone||!fields.address||!/^[0-9]{6}$/.test(fields.pin))
          return alert('Recipient name, phone, address and a valid 6-digit destination PIN are required. Correct the customer delivery details before generating a label.');
        try{window.MQBShippingLabelPDF.download({order:record,shop:config,profile});logStaffActivity('shipping_label_download','Order '+(record.orderId||record.__key));}
        catch(e){alert('Could not create label: '+textError(e));}
      });
    });
    node.querySelectorAll('.cloud-download-invoice').forEach(el=>{
      const card=el.closest('article');const record=visible[Array.prototype.indexOf.call(node.children,card)];
      el.addEventListener('click',()=>window.downloadOrderInvoice(record.__uid||'POS',record.__key));
    });
  };
  let selectedAdminDetailUID='';
  const formatActivityDate=v=>{
    const n=Number(v);if(!Number.isFinite(n)||n<=0)return 'Not available';
    const d=new Date(n);return Number.isNaN(d.getTime())?'Not available':d.toLocaleString('en-IN',{dateStyle:'medium',timeStyle:'short'});
  };
  const customerOrders=uid=>orders.filter(o=>o.__uid===uid && (isSuperAdmin() || !live.adminControls?.orderVisibleAfter || (new Date(o.date).getTime()||0)>=Number(live.adminControls.orderVisibleAfter))).sort((a,b)=>String(b.date||'').localeCompare(String(a.date||'')));
  const cartEvents=uid=>Object.values(live.cartActivity?.[uid]||{})
    .filter(e=>e && typeof e==='object' && (isSuperAdmin() || !live.adminControls?.customerActivityVisibleAfter || Number(e.at)>=Number(live.adminControls.customerActivityVisibleAfter)))
    .sort((a,b)=>(Number(b.at)||0)-(Number(a.at)||0));
  const formatAddress=addr=>{
    if(typeof addr==='string')return addr;
    if(addr&&typeof addr==='object')return [addr.line1,addr.line2,addr.street,addr.city,addr.state,addr.postalCode].filter(Boolean).join(', ');
    return '';
  };
  window.closeAdminCustomerDetails=()=>{$('adminCustomerDetail')?.classList.add('hidden');selectedAdminDetailUID='';};
  window.renderAdminCustomerDetails=uid=>{
    const node=$('adminCustomerDetailContent');if(!node||!isAdmin())return;
    const profile=live.profiles?.[uid]||{};
    const history=customerOrders(uid);
    const activity=cartEvents(uid).slice(0,50);
    const latest=history[0]||{};
    const addresses=[...new Set([
      formatAddress(profile.address),...(Array.isArray(profile.addresses)?profile.addresses.map(formatAddress):[]),
      ...history.map(o=>[o.address,o.postalCode].filter(Boolean).join(' — '))
    ].filter(Boolean))].slice(0,12);
    const contactName=profile.name||latest.customerName||'Customer';
    const contactEmail=profile.email||latest.customerEmail||'Not available';
    const contactPhone=profile.phone||latest.customerPhone||'Not available';
    const desc={added:'Added to cart',quantity_increased:'Increased quantity',quantity_decreased:'Reduced quantity',removed:'Removed from cart'};
    node.innerHTML=`<div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
      <div class="bg-stone-50 border rounded-lg p-3 space-y-1"><div><strong>Name:</strong> ${esc(contactName)}</div>
      <div><strong>Email:</strong> ${esc(contactEmail)}</div><div><strong>Phone:</strong> ${esc(contactPhone)}</div>
      <div class="break-all"><strong>Customer UID:</strong> ${esc(uid)}</div><div><strong>Registered:</strong> ${esc(formatActivityDate(profile.createdAt))}</div></div>
      <div class="bg-stone-50 border rounded-lg p-3 space-y-1"><strong>Saved / order delivery addresses:</strong>
      ${addresses.length?addresses.map(a=>`<p class="border-b py-1">${esc(a)}</p>`).join(''):'<p>No address recorded yet.</p>'}</div></div>
      <div class="border-t pt-3"><h6 class="font-bold text-sm mb-1">Cart activity — last 50 changes</h6>
      <p class="text-[11px] text-neutral-500 mb-2">Customer-device-reported actions; not proof of payment or a verified audit. Older cart actions were not tracked.</p>
      ${activity.length?`<div class="max-h-64 overflow-y-auto space-y-1">${activity.map(a=>`<div class="border rounded-lg p-2"><strong>${esc(desc[a.action]||'Cart action')}</strong>: ${esc(a.title||a.productId||'Product')} · Qty after: ${esc(a.qtyAfter)} <span class="text-neutral-500">· ${esc(formatActivityDate(a.at))}</span></div>`).join('')}</div>`:'<p class="text-neutral-500">No recorded cart activity yet (or activity permissions not activated).</p>'}</div>
      <div class="border-t pt-3"><h6 class="font-bold text-sm mb-1">Order history (${history.length})</h6>
      ${history.length?history.slice(0,25).map(o=>`<p class="border-b py-1">${esc(o.orderId||o.__key)} · ${esc(o.status||'Requested')} · ${esc(o.date||'')}</p>`).join(''):'<p>No orders submitted yet.</p>'}</div>`;
    $('adminCustomerDetail')?.classList.remove('hidden');
  };
  window.showAdminCustomerDetails=uid=>{
    if(!ensureAdmin()||!Object.prototype.hasOwnProperty.call(live.profiles||{},uid))return;
    selectedAdminDetailUID=uid;renderAdminCustomerDetails(uid);
    $('adminCustomerDetail')?.scrollIntoView({behavior:'smooth',block:'nearest'});
  };
  window.searchAdminCustomers=()=>{if(ensureAdmin())renderAdminCustomers();};
  window.renderAdminCustomers=()=>{
    const node=$('adminCustomersTableBody');if(!node)return;
    if(!isAdmin()){node.textContent='Admin access required.';return;}
    const search=String($('adminCustomerSearch')?.value||'').trim().toLowerCase();
    const profiles=Object.entries(live.profiles||{}).filter(([uid,p])=>
      [uid,p.name,p.email,p.phone,p.address,...(Array.isArray(p.addresses)?p.addresses.map(formatAddress):[])].some(v=>String(v??'').toLowerCase().includes(search)) ||
      orders.some(o=>o.__uid===uid && [o.orderId,o.customerName,o.customerPhone,o.customerEmail,o.address,o.postalCode].some(v=>String(v??'').toLowerCase().includes(search))) ||
      cartEvents(uid).some(e=>String(e.title||e.productId||'').toLowerCase().includes(search)));
    const count=$('adminCustomerSearchCount');if(count)count.textContent=profiles.length+' matching customer(s)';
    node.innerHTML=profiles.length?profiles.map(([uid,p])=>{
      const history=customerOrders(uid);
      const activity=cartEvents(uid);
      const latest=history[0]||{};
      const recent=activity[0];
      return `<tr class="border-b">
      <td class="p-3"><strong>${esc(p.name||'Customer')}</strong><div class="text-[10px] text-neutral-500 break-all">ID: ${esc(uid)}</div></td>
      <td class="p-3">Customer</td><td class="p-3">${esc(p.phone||latest.customerPhone||'')}</td><td class="p-3">${esc(p.email||latest.customerEmail||'')}</td>
      <td class="p-3">${history.length} order(s)<br><span class="text-[10px] text-neutral-500">${recent?esc(recent.action.replace(/_/g,' '))+' · '+esc(formatActivityDate(recent.at)):'No cart events yet'}</span></td>
      <td class="p-3 text-right space-y-1">
        <button type="button" class="view-customer-details bg-brand-darkgreen text-white px-2 py-1.5 rounded font-bold">Account &amp; activity</button>
        <button type="button" class="view-customer-orders border px-2 py-1.5 rounded font-bold">Order history</button>
        <button type="button" class="send-customer-reset border border-emerald-700 text-emerald-800 px-2 py-1.5 rounded font-bold" ${p.email?'':'disabled'}>Send reset email</button>
      </td></tr>`;
    }).join(''):'<tr><td class="p-4" colspan="6">No customer profiles match this search.</td></tr>';
    node.querySelectorAll('.view-customer-details').forEach((el,index)=>{
      el.addEventListener('click',()=>window.showAdminCustomerDetails(profiles[index][0]));
    });
    node.querySelectorAll('.view-customer-orders').forEach((el,index)=>{
      el.addEventListener('click',()=>window.showAdminCustomerOrders(profiles[index][0]));
    });
    node.querySelectorAll('.send-customer-reset').forEach((el,index)=>{
      el.addEventListener('click',async()=>{
        if(!ensureAdmin())return;
        const email=String(profiles[index][1].email||'').trim();
        if(!email||!confirm('Send a Firebase password-reset email to '+email+'? The recipient sets their own password.'))return;
        el.disabled=true;
        try {await live.sendPasswordReset(email);alert('Reset request submitted. If the account exists, Firebase will email the customer.');}
        catch(err){alert('Reset request failed: '+textError(err));}
        finally{el.disabled=false;}
      });
    });
  };
  window.openManageUserModal=()=>alert('Passwords and user roles are managed in Firebase Authentication and by trusted server tools, not in the customer browser.');
  window.saveUserManagement=window.deleteUserAccount=()=>alert('Account changes are disabled here for safety. Use Firebase Authentication and a trusted admin backend.');
  window.downloadSystemBackup=()=>{
    if(!ensureStoreEditor())return;
    const json=JSON.stringify({timestamp:new Date().toISOString(),note:'Browser snapshot only. Export the complete database from Firebase Console for an authoritative backup.',products,orders,config:cleanSettings().config},null,2);
    const blob=new Blob([json],{type:'application/json'});const u=URL.createObjectURL(blob);const a=document.createElement('a');
    a.href=u;a.download='mqb-owner-snapshot-'+Date.now()+'.json';a.click();setTimeout(()=>URL.revokeObjectURL(u),2000);
  };
  window.saveApiGatewaySettings=()=>alert('Never save SMS or webhook secret keys in a public website. Use a trusted backend for API connections.');
  window.handlePhotoFileInput=e=>{
    if(window.MQBLocalProductMedia?.select) return window.MQBLocalProductMedia.select(e,'image');
    alert('Product image uploader has not loaded. Refresh the site and try again.');
  };
  window.completePosSale=()=>alert('POS sale finalization needs a server-side stock and payment transaction. Do not mark unverified sales as paid.');
  // --- V23: Staff roles, provisioning and staff dashboard access ---
  const staffTabAllow={
    admin:['hub','expert','features','orders','inventory','reviews','branches','shipping','pos','analytics','coupons','customers','salesmodifier','cms','payments','staff'],
    owner:['hub','expert','orders','inventory','reviews','branches','shipping','pos','analytics','coupons','customers','cms','payments'],
    manager:['hub','orders','inventory','reviews','shipping','analytics','customers']
  };
  window.renderStaffRoleTable=()=>{
    const el=$('staffRoleTable');if(!el)return;
    if(!isSuperAdmin()){el.textContent='Super Admin access required.';return;}
    const entries=Object.entries(live.staffRecords||{}).sort(([,a],[,b])=>String(a.name||'').localeCompare(String(b.name||'')));
    el.innerHTML=entries.length?entries.map(([uid,p])=>`<div class="p-3 border rounded-xl bg-white space-y-2" data-staff-row>
      <div class="font-bold">${esc(p.name||'Staff')} <span class="text-xs text-neutral-500">${esc(p.active?'Active':'Disabled')}</span></div>
      <div class="text-xs break-all">${esc(p.email||'')} · UID: ${esc(uid)}</div>
      <div class="flex flex-wrap items-center gap-2">
        <select class="staff-role-select border rounded p-2 text-xs" aria-label="Staff role">
          <option value="manager" ${p.role==='manager'?'selected':''}>Manager</option>
          <option value="owner" ${p.role==='owner'?'selected':''}>Owner</option>
        </select>
        <button type="button" class="staff-save-role rounded bg-emerald-900 text-white px-3 py-2 text-xs font-bold">Save Role</button>
        <button type="button" class="staff-toggle-active rounded border px-3 py-2 text-xs font-bold">${p.active?'Disable Login':'Enable Login'}</button>
        <button type="button" class="staff-reset-password rounded border px-3 py-2 text-xs">Email Password Reset</button>
      </div>
    </div>`).join(''):'<p class="text-sm text-neutral-600">No staff accounts assigned yet.</p>';
    entries.forEach(([uid,staff],i)=>{
      const row=el.querySelectorAll('[data-staff-row]')[i];
      row.querySelector('.staff-save-role')?.addEventListener('click',async()=>{
        if(!ensureSuperAdmin())return;
        const role=row.querySelector('.staff-role-select').value;
        if(!confirm('Change '+staff.name+' to '+role+'? Access permissions will change immediately.'))return;
        try{await live.editStaffRole(uid,{role,active:staff.active===true});logStaffActivity('staff_role_change','Changed staff '+uid.slice(0,20)+' role to '+role);alert('Staff role updated in Firebase.');}
        catch(e){alert('Role change failed: '+textError(e));}
      });
      row.querySelector('.staff-toggle-active')?.addEventListener('click',async()=>{
        if(!ensureSuperAdmin())return;
        const active=staff.active!==true;
        if(!confirm((active?'Enable':'Disable')+' staff dashboard access for '+staff.name+'?'))return;
        try{await live.editStaffRole(uid,{role:staff.role,active});alert('Staff access updated.');}
        catch(e){alert('Update failed: '+textError(e));}
      });
      row.querySelector('.staff-reset-password')?.addEventListener('click',async()=>{
        if(!ensureSuperAdmin())return;
        if(!staff.email||!confirm('Send a reset email to '+staff.email+'?'))return;
        try{await live.sendPasswordReset(staff.email);alert('Password setup/reset email requested.');}
        catch(e){alert('Reset email failed: '+textError(e));}
      });
    });
  };
  window.handleCreateStaff=async e=>{
    e.preventDefault();if(!ensureSuperAdmin())return;
    const btn=$('staffCreateBtn');const notice=$('staffRoleStatus');
    if(btn)btn.disabled=true;
    try{
      const result=await live.createStaff({
        name:$('staffCreateName')?.value,
        email:$('staffCreateEmail')?.value,
        role:$('staffCreateRole')?.value
      });
      $('staffCreateForm')?.reset();
      if(notice){notice.className='text-xs text-emerald-800';notice.textContent='Created Firebase staff account UID: '+result.uid+'. '+(result.resetSent?'Password setup email sent.':'Email could not be sent: ask staff to use Forgot Password on the login page.');}
    }catch(error){if(notice){notice.className='text-xs text-red-700';notice.textContent='Could not create staff: '+textError(error);}}
    finally{if(btn)btn.disabled=false;}
  };
  window.handleAssignExistingStaff=async e=>{
    e.preventDefault();if(!ensureSuperAdmin())return;
    const data={uid:$('staffExistingUid')?.value,name:$('staffExistingName')?.value,email:$('staffExistingEmail')?.value,role:$('staffExistingRole')?.value};
    if(!confirm('I verified this exact UID and email belong to the intended staff member in Firebase Authentication. Assign '+data.role+' access?'))return;
    try{await live.assignExistingStaff(data);$('staffExistingForm')?.reset();alert('Staff role assigned in Firebase.');}
    catch(error){alert('Role assignment failed: '+textError(error));}
  };
  const applyStaffTabs=()=>{
    const role=currentUser?.role||'';
    const allowed=staffTabAllow[role]||[];
    const tabs=['hub','expert','features','orders','inventory','reviews','branches','shipping','pos','analytics','coupons','customers','salesmodifier','cms','payments','staff'];
    tabs.forEach(tab=>{
      const btn=$('adminTabBtn-'+tab);
      if(btn)btn.classList.toggle('hidden',!allowed.includes(tab));
    });
    // Managers may inspect inventory but cannot use edit controls.
    if(role==='manager') $('adminInventoryTableBody')?.querySelectorAll('button:not(.mqb33-review-action)').forEach(btn=>btn.classList.add('hidden'));
    $('staffRoleTabHint')?.classList.toggle('hidden',role!=='admin');
    $('adminTabBtn-staffactivity')?.classList.toggle('hidden',role!=='admin');
  };
  const originalDashboard=window.openAdminDashboardModal;
  window.openAdminDashboardModal=()=>{
    if(!ensureAdmin())return;
    originalDashboard();
    applyStaffTabs();
    const badge=$('portalRoleBadge');
    if(badge)badge.textContent=currentUser.role==='admin'?'Verified Super Admin · Full Control':currentUser.role==='owner'?'Owner · Store Operations':'Manager · Orders & Shipping';
  };
  const originalTab=window.switchAdminTab;
  window.switchAdminTab=tab=>{
    if(!isAdmin() || !(staffTabAllow[currentUser.role]||[]).includes(tab))return;
    // The original V20 dashboard lists its original tabs only. Calling it for
    // 'staff' hides those panels but does not reveal adminTab-staff, leaving a
    // blank modal. Keep the original navigation, then explicitly toggle the
    // new V23 panel without modifying js/app.js or the legacy dashboard tabs.
    const staffPanel=$('adminTab-staff');
    const staffButton=$('adminTabBtn-staff');
    const reviewPanel=$('adminTab-reviews');
    originalTab(tab);
    // The original switcher resets button CSS classes. Restore role-aware
    // visibility after every switch so Managers cannot see privileged tabs.
    applyStaffTabs();
    if(staffPanel){
      if(tab==='staff') staffPanel.classList.remove('hidden');
      else staffPanel.classList.add('hidden');
    }
    if(staffButton && isSuperAdmin()) staffButton.className='px-4 py-3 border-b-2 font-bold whitespace-nowrap '+
      (tab==='staff'?'border-brand-charcoal text-brand-charcoal bg-white':'border-transparent text-neutral-500 hover:text-black');
    if(reviewPanel)reviewPanel.classList.toggle('hidden',tab!=='reviews');
    if(tab==='reviews')window.mqb33RenderAdminReviews?.();
    if(tab==='staff') renderStaffRoleTable();
  };
  // Re-rendering inventory must not restore manager edit buttons.
  const originalInventory=window.renderAdminInventory;
  window.renderAdminInventory=()=>{originalInventory();applyStaffTabs();};
  // V25: Store categories live at /publicSettings/customCategories under existing admin rules.
  // This never removes or rewrites any existing product records.
  window.renderCustomCategoryList=()=>{
    const list=$('customCategoryList');if(!list)return;
    list.replaceChildren();
    const custom=Array.isArray(config.customCategories)?config.customCategories:[];
    for(const name of custom){
      const row=document.createElement('div');row.className='flex items-center justify-between gap-2 p-2 border rounded';
      const text=document.createElement('span');text.textContent=name;text.className='break-all';
      const controls=document.createElement('div');controls.className='flex gap-2 shrink-0';
      const button=(label,fn)=>{const b=document.createElement('button');b.type='button';b.textContent=label;b.className='border rounded px-2 py-1';b.addEventListener('click',fn);return b;};
      controls.append(button('Rename',()=>window.renameProductCategory(name)),button('Delete',()=>window.deleteProductCategory(name)));
      row.append(text,controls);list.appendChild(row);
    }
    if(!custom.length){const t=document.createElement('p');t.className='text-neutral-500';t.textContent='No custom categories added yet.';list.appendChild(t);}
  };
  const categoryStatus=(msg,bad=false)=>{const el=$('customCategoryNotice');if(el){el.textContent=msg;el.className='text-xs '+(bad?'text-red-700':'text-emerald-800');}};
  const categoryValid=name=>{
    if(name.length<2||name.length>60||/[<>\\]/.test(name)||/[\x00-\x1f]/.test(name))throw Error('Use 2–60 characters without <, > or backslash.');
    if(storeCategories().some(c=>c.toLowerCase()===name.toLowerCase()))throw Error('That category already exists.');
  };
  const saveCustomCategories=async next=>{
    if(!canEditStore())throw Error('Only Super Admin or Owner may manage categories.');
    // Public settings have their own admin-only Firebase write rules.
    await live.db.ref('publicSettings/customCategories').set(next);
    config.customCategories=next;renderCategoryChips();refreshProductCategoryOptions();renderCustomCategoryList();
    logStaffActivity('category_change','Saved '+next.length+' custom categories');
  };
  window.handleAddProductCategory=async e=>{
    e.preventDefault();
    try{const name=String($('newProductCategory')?.value||'').trim().replace(/\s+/g,' ');
      categoryValid(name);await saveCustomCategories([...(config.customCategories||[]),name]);$('newProductCategory').value='';categoryStatus('Category added and saved to Firebase.');
    }catch(e){categoryStatus(textError(e),true);}
  };
  window.renameProductCategory=async old=>{
    if(!canEditStore())return;
    const nextName=prompt('Rename category. Products already assigned to the old name will NOT be changed automatically:',old);
    if(nextName===null)return;
    const name=String(nextName).trim().replace(/\s+/g,' ');if(name===old)return;
    try{categoryValid(name);
      if(products.some(p=>p.category===old))throw Error('Category is currently assigned to products. Edit those products first, then rename the empty category.');
      await saveCustomCategories((config.customCategories||[]).map(c=>c===old?name:c));categoryStatus('Category renamed and synchronized.');
    }catch(e){categoryStatus(textError(e),true);}
  };
  window.deleteProductCategory=async name=>{
    if(!canEditStore())return;
    if(products.some(p=>p.category===name)){categoryStatus('Category has products. Reassign those products before deleting.',true);return;}
    if(!confirm('Remove custom category "'+name+'" from category choices? No products will be deleted.'))return;
    try{await saveCustomCategories((config.customCategories||[]).filter(c=>c!==name));categoryStatus('Category removed from choices; existing products untouched.');}
    catch(e){categoryStatus(textError(e),true);}
  };

  // V25.1: Opening the staff portal while signed in must reopen the dashboard,
  // not display another password form (which looked like an automatic logout).
  window.openStaffPortal=()=>{
    if(isAdmin()){
      closeAdminLoginModal();
      window.openAdminDashboardModal();
    }else openAdminLoginModal();
  };
  window.backToStoreWithoutLogout=()=>{
    window.closeStaffProfile?.();
    closeAdminDashboardModal();
    syncStaffNavigation(isAdmin());
  };
  // V25: a staff session does not end when the dashboard or profile is closed.
  window.openStaffProfile=()=>{
    if(!isAdmin())return alert('Sign in as staff first.');
    $('staffProfileName').textContent=currentUser.name||'Staff';
    $('staffProfileEmail').textContent=currentUser.email||'';
    $('staffProfileUID').textContent=live.uid||'';
    $('staffProfileRole').textContent=({admin:'Super Admin',owner:'Owner',manager:'Manager'})[currentUser.role]||currentUser.role;
    $('staffProfileModal').classList.remove('hidden');
  };
  window.closeStaffProfile=()=>{$('staffProfileModal')?.classList.add('hidden');};
  window.confirmStaffLogout=async()=>{
    if(!confirm('Log out of your staff account? Closing the dashboard does not log you out.'))return;
    const success=await window.logoutCurrentUser();
    if(success) alert('Staff account signed out successfully.');
  };
  // Reopening the dashboard after returning to the storefront uses the active login.

  // V25: POS finalization runs ONLY through a trusted, deployed Cloud Function.
  // Client cannot write POS sale records or reduce stock directly.
  let posPendingId=null,posPendingSignature='';
  window.completePosSale=async()=>{
    if(!canEditStore())return alert('Only Super Admin or authorized Owner may finish POS sales.');
    if(window.mqbPosBusy)return;
    if(!Array.isArray(posTicket)||!posTicket.length)return alert('Add at least one item to the POS bill.');
    const paymentMethod=$('posPaymentMethod')?.value;
    if(!['Cash','UPI','Card'].includes(paymentMethod))return alert('Select a payment method.');
    if(!$('posPaymentConfirmed')?.checked)return alert('Confirm that you personally verified payment before completing the bill.');
    if(!window.firebase?.functions)return alert('Secure POS backend SDK unavailable. Check network. Sale was NOT completed.');
    const name=String($('posCustName')?.value||'').trim().slice(0,120);
    const phone=String($('posCustPhone')?.value||'').trim().slice(0,25);
    const postalCode=String($('posCustPincode')?.value||'').trim().slice(0,10);
    const reference=String($('posPaymentReference')?.value||'').trim().slice(0,100);
    const items=posTicket.map(i=>({id:i.id,qty:i.qty}));
    const expectedTotalPaise=posTicket.reduce((n,i)=>n+Math.round(Number(i.salePrice)*100)*i.qty,0);
    const signature=JSON.stringify({items,paymentMethod,name,phone,postalCode,reference,expectedTotalPaise});
    if(signature!==posPendingSignature){posPendingId='POS-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2,10);posPendingSignature=signature;}
    if(!confirm('You verified the payment in person or in your receiving bank/terminal, and the sale amount is correct? Complete this POS sale and reduce cloud stock?'))return;
    const btn=$('posCompleteBtn');window.mqbPosBusy=true;if(btn)btn.disabled=true;
    try{
      const callable=firebase.app().functions('asia-south1').httpsCallable('completeShowroomPos');
      const response=await callable({saleId:posPendingId,items,expectedTotalPaise,paymentMethod,customerName:name,customerPhone:phone,postalCode,reference,paymentAttested:true});
      const sale=response.data;
      if(!sale||sale.status!=='Completed')throw Error('Server did not confirm sale completion. Do not collect a duplicate payment.');
      posTicket=[];renderPosTicketUI();
      for(const id of ['posCustName','posCustPhone','posCustPincode','posPaymentReference'])if($(id))$(id).value='';
      if($('posPaymentConfirmed'))$('posPaymentConfirmed').checked=false;
      posPendingId=null;posPendingSignature='';
      window.showPosReceipt(sale);
    }catch(error){
      alert('POS sale NOT confirmed: '+textError(error)+'\nIf the server timed out, retry this same bill. The request ID prevents duplicate stock deductions.');
    }finally{window.mqbPosBusy=false;if(btn)btn.disabled=false;}
  };
  window.showPosReceipt=sale=>{
    const box=$('posReceiptContent');if(!box)return;
    box.replaceChildren();
    const line=(key,value)=>{const p=document.createElement('p');const b=document.createElement('strong');b.textContent=key+': ';p.append(b,document.createTextNode(String(value||'')));box.appendChild(p);};
    const rupees=n=>'INR '+Number(n||0).toFixed(2);
    const h=document.createElement('h2');h.textContent='MOIN QURAN BOX — POS RECEIPT';h.className='text-lg font-bold';box.appendChild(h);
    line('Sale number',sale.orderId);line('Date',sale.date);line('Payment method',sale.paymentMethod);
    line('Payment', 'Manually verified by staff');line('Customer',sale.customerName||'Walk-in customer');
    if(sale.customerPhone)line('Phone',sale.customerPhone);
    const list=document.createElement('div');list.className='my-4 border-y py-2';
    for(const item of sale.items||[]){const p=document.createElement('p');p.textContent=item.title+' — '+item.qty+' × '+rupees(item.salePrice)+' = '+rupees(item.qty*item.salePrice);list.appendChild(p);}
    box.appendChild(list);line('TOTAL RECEIVED',rupees(sale.total));
    const foot=document.createElement('p');foot.className='text-xs mt-3';foot.textContent='POS receipt only; not a GST tax invoice. Payment confirmation is based on staff attestation. Return/refund per store policy.';box.appendChild(foot);
    $('posReceiptModal')?.classList.remove('hidden');
  };
  window.closePosReceipt=()=>{$('posReceiptModal')?.classList.add('hidden');};
  // Profile icon opens the correct dashboard for all verified staff roles.
  window.handleUserIconClick=()=>{
    if(currentUser && ['admin','owner','manager'].includes(currentUser.role)) openAdminDashboardModal();
    else if(currentUser) openCustomerProfileModal();
    else openCustomerAuthModal('login');
  };
  // V25.5: Best-effort per-staff client activity log. These events are NOT server-authoritative.
  const staffEventActions=new Set(['staff_login','staff_logout','product_save','order_status','shipping_save',
    'payment_verification','payment_reset','category_change','store_settings','customer_record_view',
    'shipping_label_download','order_note','order_history_filter','staff_role_change','history_control','sales_summary_reset']);
  async function logStaffActivity(action,detail=''){
    if(!isAdmin()||!staffEventActions.has(action)||!live.db||!live.uid)return false;
    const event={actorUid:live.uid,actorEmail:String(live.auth?.currentUser?.email||'').slice(0,254),
      actorRole:currentUser.role,action,detail:String(detail||'').slice(0,160),at:firebase.database.ServerValue.TIMESTAMP};
    try{await live.db.ref('staffActivity/'+live.uid).push(event);return true;}
    catch(error){console.warn('Staff activity was not saved:',error?.code||error?.message);return false;}
  }
  window.mqbLogStaffAction=logStaffActivity;
  const activityDate=n=>new Date(Number(n)||0).toLocaleString('en-IN',{dateStyle:'medium',timeStyle:'short'});
  const actionLabel={staff_login:'Staff login',staff_logout:'Staff logout',product_save:'Product saved',
    order_status:'Order status changed',shipping_save:'Shipping updated',payment_verification:'Payment verification',
    payment_reset:'Payment verification reset',category_change:'Category changed',store_settings:'Store settings changed',
    order_note:'Private order note added',customer_record_view:'Customer details accessed',shipping_label_download:'Shipping label downloaded',
    order_history_filter:'Order history searched',staff_role_change:'Staff role changed',
    history_control:'History visibility adjusted',sales_summary_reset:'Sales summary reset'};
  window.renderStaffActivity=()=>{
    const root=$('staffActivityList');if(!root)return;
    if(!isSuperAdmin()){root.textContent='Only Super Admin can view the staff activity dashboard.';return;}
    const period=$('staffActivityPeriod')?.value||'day';const filter=String($('staffActivityStaff')?.value||'');
    const cutoff=Date.now()-(period==='month'?30:period==='week'?7:1)*86400000;
    const all=Object.entries(live.staffEvents||{}).flatMap(([uid,events])=>
      Object.values(events||{}).filter(e=>e&&typeof e==='object').map(e=>({...e,actorUid:uid})));
    const staffSelect=$('staffActivityStaff');if(staffSelect){
      const prev=staffSelect.value;const ids=[...new Set(all.map(e=>e.actorUid))];
      staffSelect.replaceChildren(new Option('All staff',''));
      for(const uid of ids){const u=(live.staffRecords||{})[uid];staffSelect.add(new Option((u?.name||u?.email||uid)+' ('+uid.slice(0,7)+')',uid));}
      if([...staffSelect.options].some(o=>o.value===prev))staffSelect.value=prev;
    }
    const visible=all.filter(e=>Number(e.at)>=cutoff&&(!filter||e.actorUid===filter)).sort((a,b)=>Number(b.at)-Number(a.at)).slice(0,300);
    $('staffActivityCount').textContent=visible.length+' events (up to 300 most recent displayed).';
    root.replaceChildren();
    if(!visible.length){root.textContent='No recorded staff actions for the selected period, or logging rules have not been activated.';return;}
    for(const e of visible){const row=document.createElement('div');row.className='border-b p-3 text-xs';
      const header=document.createElement('div');header.className='font-bold';header.textContent=(actionLabel[e.action]||e.action)+' · '+(e.actorEmail||e.actorUid);
      const detail=document.createElement('div');detail.className='text-neutral-600 break-words';detail.textContent=(e.detail||'')+' · '+activityDate(e.at);
      row.append(header,detail);root.appendChild(row);
    }
  };
  window.renderStaffHistoryControls=()=>{
    const n=$('adminControlNotice');if(n&&isSuperAdmin()){
      const c=live.adminControls||{};
      n.textContent='Order view reset: '+(c.orderVisibleAfter?activityDate(c.orderVisibleAfter):'Never')+
        ' · Cart activity view reset: '+(c.customerActivityVisibleAfter?activityDate(c.customerActivityVisibleAfter):'Never')+
        ' · Sales baseline: '+(c.salesResetAt?activityDate(c.salesResetAt):'Never')+'. Underlying records retained.';
    }
  };
  window.resetStaffVisibleHistory=async kind=>{
    if(!ensureSuperAdmin())return;
    const path={orders:'orderVisibleAfter',activity:'customerActivityVisibleAfter'}[kind];if(!path)return;
    const phrase=kind==='orders'?'order history in Owner/Manager operational views':'customer cart activity in Owner/Manager operational views';
    if(!confirm('Archive older '+phrase+'? Super Admin and customer history stay unchanged; no Firebase records are deleted.'))return;
    try{await live.db.ref('adminControls/'+path).set(firebase.database.ServerValue.TIMESTAMP);
      await logStaffActivity('history_control','Archived staff-visible '+kind+' history');
      renderStaffHistoryControls();alert('Older '+phrase+' archived from staff views. Records are preserved.');
    }catch(e){alert('Could not update history visibility: '+textError(e));}
  };
  window.restoreStaffVisibleHistory=async kind=>{
    if(!ensureSuperAdmin())return;
    const path={orders:'orderVisibleAfter',activity:'customerActivityVisibleAfter',sales:'salesResetAt'}[kind];if(!path)return;
    if(!confirm('Restore all prior '+kind+' records to operational views? No database data will be changed.'))return;
    try{await live.db.ref('adminControls/'+path).set(0);await logStaffActivity('history_control','Restored staff-visible '+kind+' history');
      if(kind==='sales'){live.salesResetAt=0;updateAnalytics();}
      renderStaffHistoryControls();alert('Historical view restored.');
    }catch(e){alert('Restore failed: '+textError(e));}
  };
  // Log important actions AFTER the corresponding Firebase operation succeeds.
  const originalProductSave=live.saveProduct.bind(live);
  live.saveProduct=async product=>{const result=await originalProductSave(product);
    await logStaffActivity('product_save','Product '+String(product.id||product.title||'').slice(0,110));return result;};
  const _viewCustomer=window.showAdminCustomerDetails;
  window.showAdminCustomerDetails=uid=>{_viewCustomer(uid);
    if(isAdmin())logStaffActivity('customer_record_view','Customer UID '+String(uid).slice(0,80));};

  const _signOut=live.signOut.bind(live);
  live.signOut=async()=>{
    if(isAdmin())await logStaffActivity('staff_logout','Signed out');
    return _signOut();
  };

  // Expand dashboard navigation with Super Admin-only Staff Activity.
  const _switchTab=window.switchAdminTab;
  window.switchAdminTab=tab=>{
    if(tab==='staffactivity'){
      if(!isSuperAdmin())return;
      _switchTab('staff');
      $('adminTab-staff')?.classList.add('hidden');
      $('adminTab-staffactivity')?.classList.remove('hidden');
      renderStaffActivity();renderStaffHistoryControls();
      return;
    }
    $('adminTab-staffactivity')?.classList.add('hidden');
    return _switchTab(tab);
  };
  // V29 — owner-managed QR + order-bound payment-submission flow.
  // Firebase RTDB rules enforce the access boundary; client checks are UX only.
  const qrP = () => live.publicPayment || {};
  const safeInlineImage = value => /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(String(value||'')) && String(value).length<200000 ? value : '';
  const setMessage = (id, text, error=false) => {const node=$(id);if(node){node.textContent=text;node.className='text-sm '+(error?'text-red-800':'text-emerald-800');}};
  const encodeImage = (file, kind) => new Promise((resolve,reject)=>{
    if(!file||!['image/png','image/jpeg','image/webp'].includes(file.type)||file.size>4000000){reject(Error('Choose a PNG, JPG or WebP image under 4 MB.'));return;}
    const url=URL.createObjectURL(file);
    const img=new Image();
    img.onload=()=>{
      try{
        const max=kind==='qr'?680:1100;
        const scale=Math.min(1,max/Math.max(img.naturalWidth,img.naturalHeight));
        const canvas=document.createElement('canvas'); canvas.width=Math.max(1,Math.round(img.naturalWidth*scale)); canvas.height=Math.max(1,Math.round(img.naturalHeight*scale));
        const context=canvas.getContext('2d'); if(!context)throw Error('Image processing unavailable');
        context.fillStyle='#fff';context.fillRect(0,0,canvas.width,canvas.height);
        context.drawImage(img,0,0,canvas.width,canvas.height);
        const limit=kind==='qr'?145000:175000;
        let data=kind==='qr'?canvas.toDataURL('image/png'):canvas.toDataURL('image/jpeg',.86);
        if(data.length>limit){
          for(const q of [.85,.78,.70,.60,.48]){data=canvas.toDataURL('image/jpeg',q);if(data.length<=limit)break;}
        }
        if(data.length>limit)throw Error(kind==='qr'?'This QR image remains too large. Crop it to only the square QR and try again.':'This screenshot is too large after compression. Crop it around payment details and try again.');
        if(!safeInlineImage(data))throw Error('Unsupported image encoding.');
        resolve(data);
      }catch(e){reject(e);}finally{URL.revokeObjectURL(url);}
    };
    img.onerror=()=>{URL.revokeObjectURL(url);reject(Error('Could not read this image.'));};
    img.src=url;
  });
  window.mqb29RefreshQrAdmin=()=>{
    if(!canEditStore())return;
    const p=qrP();
    if($('mqb29StoreUpiId')&&document.activeElement!==$('mqb29StoreUpiId'))$('mqb29StoreUpiId').value=p.upiId||'';
    if($('mqb29StorePayee')&&document.activeElement!==$('mqb29StorePayee'))$('mqb29StorePayee').value=p.payee||'';
    const im=$('mqb29AdminQrPreview'),src=safeInlineImage(p.qrImage);
    if(im){im.src=src||'';im.classList.toggle('hidden',!src);}
  };
  window.mqb29SaveQr=async event=>{
    event.preventDefault();if(!ensureStoreEditor())return;
    const upiId=String($('mqb29StoreUpiId')?.value||'').trim();
    const payee=String($('mqb29StorePayee')?.value||'').trim();
    if(!/^[A-Za-z0-9._-]{2,80}@[A-Za-z0-9._-]{2,40}$/.test(upiId))return setMessage('mqb29QrAdminStatus','Enter a valid receiving UPI ID, e.g. store@bank.',true);
    if(payee.length<2||payee.length>120)return setMessage('mqb29QrAdminStatus','Enter the correct receiving bank account name.',true);
    let qr=safeInlineImage(qrP().qrImage);
    const file=$('mqb29QrUpload')?.files?.[0];
    try{
      if(file)qr=await encodeImage(file,'qr');
      if(!qr)throw Error('Upload your UPI QR image before saving.');
      setMessage('mqb29QrAdminStatus','Saving QR settings to Firebase…');
      await live.db.ref('publicSettings').update({paymentUpiId:upiId,paymentPayeeName:payee,paymentQrImage:qr});
      if($('mqb29QrUpload'))$('mqb29QrUpload').value='';
      setMessage('mqb29QrAdminStatus','✓ QR payment details saved. Verify the QR scans to your own bank account.');
      logStaffActivity('store_settings','Store UPI QR updated');
    }catch(err){setMessage('mqb29QrAdminStatus','Could not save QR: '+textError(err),true);}
  };
  window.mqb29DisableQr=async()=>{
    if(!ensureStoreEditor()||!confirm('Disable QR payments for all new customer payments? Existing order requests and payment receipts are preserved.'))return;
    try{await live.db.ref('publicSettings').update({paymentQrImage:'',paymentUpiId:'',paymentPayeeName:''});setMessage('mqb29QrAdminStatus','QR payments disabled.');}
    catch(e){setMessage('mqb29QrAdminStatus','Could not disable QR: '+textError(e),true);}
  };
  let amountTarget=null;
  const orderRef=(uid,key)=>orders.find(o=>o.__uid===uid&&o.__key===key);
  const allowedOrderKey=(uid,key)=>typeof uid==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(uid)&&typeof key==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(key);
  window.mqb29OpenAmount=(uid,key)=>{
    if(!ensureStoreEditor()||!allowedOrderKey(uid,key))return;
    const o=orderRef(uid,key);if(!o||o.paymentMethod!=='Manual UPI')return alert('UPI order not found.');
    amountTarget={uid,key};
    $('mqb29AmountOrderInfo').textContent='Order '+o.orderId+' · estimated item value ₹'+price(o.total).toLocaleString('en-IN')+'. Verify items and shipping before approving.';
    $('mqb29FinalAmount').value=o.paymentRequest?.amount||'';
    $('mqb29AmountNote').value=o.paymentRequest?.note||'';
    $('mqb29AmountStatus').textContent='';$('mqb29AmountModal').classList.remove('hidden');
  };
  window.mqb29CloseAmount=()=>{amountTarget=null;$('mqb29AmountModal')?.classList.add('hidden');};
  window.mqb29SavePayable=async event=>{
    event.preventDefault();if(!ensureStoreEditor()||!amountTarget)return;
    const amount=Number($('mqb29FinalAmount')?.value);
    if(!Number.isFinite(amount)||amount<1||amount>9999999||Math.round(amount*100)/100!==amount)return setMessage('mqb29AmountStatus','Enter a valid final amount with up to two decimal places.',true);
    const {uid,key}=amountTarget,o=orderRef(uid,key);
    if(!o||o.paymentStatus==='verified')return setMessage('mqb29AmountStatus','Payment already verified; do not change the payable amount.',true);
    if(['Requested','Cancelled','Returned','Delivered'].includes(o.status))return setMessage('mqb29AmountStatus','Confirm the order and stock before approving payment. This order status does not allow a new payment request.',true);
    try{
      const prior=(await live.db.ref('paymentSubmissions/'+uid+'/'+key).once('value')).val();
      if(prior)throw Error('Customer already submitted payment details. Review the receipt before changing the amount.');
      await live.db.ref('orderRequests/'+uid+'/'+key+'/paymentRequest').set({amount,note:String($('mqb29AmountNote')?.value||'').trim().slice(0,240),confirmedBy:live.uid,confirmedAt:firebase.database.ServerValue.TIMESTAMP});
      setMessage('mqb29AmountStatus','✓ Final amount approved. Customer can now view the payment QR.');
      mqb31BestEffortNote(uid,key,'Amount approval','Owner approved UPI payable amount ₹'+amount.toFixed(2)+'. This does not confirm receipt of money.');
      logStaffActivity('store_settings','Approved UPI amount for '+o.orderId);
      setTimeout(()=>window.mqb29CloseAmount(),700);
    }catch(error){setMessage('mqb29AmountStatus','Not saved: '+textError(error),true);}
  };
  // V35.5: Use only owner-confirmed amount + the SAME receiving VPA as the existing QR settings.
  // This is a convenience UPI-app launcher, NOT a payment gateway or payment verification.
  const mqb355Android = () => /Android/i.test(String(navigator.userAgent||''));
  const mqb355UpiIntent = (order, settings) => {
    const vpa=String(settings?.upiId||'').trim();
    const name=String(settings?.payee||'').trim();
    const amount=Number(order?.paymentRequest?.amount);
    if(!/^[A-Za-z0-9._-]{2,80}@[A-Za-z0-9._-]{2,40}$/.test(vpa))return '';
    if(name.length<2 || name.length>120)return '';
    if(!Number.isFinite(amount) || amount<1 || amount>9999999 || Math.abs(Math.round(amount*100)-amount*100)>0.00001)return '';
    const note=('MQB order '+String(order?.orderId||'').replace(/[^A-Za-z0-9_-]/g,'').slice(0,50)).trim();
    return 'upi://pay?'+new URLSearchParams({pa:vpa,pn:name,am:amount.toFixed(2),cu:'INR',tn:note}).toString();
  };
  const mqb355PaymentEligible=(order, settings)=>!!(
    order && live.uid && order.__uid===live.uid && !isAdmin() &&
    order.paymentMethod==='Manual UPI' && order.paymentStatus!=='verified' &&
    !['Requested','Cancelled','Returned','Delivered'].includes(order.status) &&
    safeInlineImage(settings?.qrImage) && mqb355UpiIntent(order,settings)
  );
  const mqb355PayNotice=message=>setMessage('mqb29ProofStatus',message,false);
  const mqb355UpiLink=$('mqb29UpiDeepLink');
  if(mqb355UpiLink){
    mqb355UpiLink.textContent='📱 UPI Pay Now — Open Payment App';
    mqb355UpiLink.className='mqb355-pay-now bg-brand-darkgreen text-white py-3 px-4 rounded-xl font-extrabold text-center w-full block shadow-sm';
    mqb355UpiLink.setAttribute('aria-label','Pay approved order amount in a UPI app on Android');
    // Keep the existing Copy UPI ID fallback but lead with the Pay Now action.
    mqb355UpiLink.parentElement?.prepend(mqb355UpiLink);
    const note=document.createElement('p');note.id='mqb355PayInstructions';
    note.className='w-full text-xs text-amber-900 rounded-lg bg-amber-50 px-3 py-2 leading-relaxed';
    mqb355UpiLink.parentElement?.insertAdjacentElement('afterend',note);
    mqb355UpiLink.addEventListener('click',event=>{
      // Recheck at the actual click; showing a link is NOT evidence of an approved payment.
      const order=payTarget&&orderRef(payTarget.uid,payTarget.key);
      const config=qrP();
      const refreshed=mqb355PaymentEligible(order,config)?mqb355UpiIntent(order,config):'';
      if(!mqb355Android()||!refreshed||mqb355UpiLink.getAttribute('href')!==refreshed){
        event.preventDefault();
        mqb355PayNotice('Cannot open payment app. Refresh this order and verify the owner-approved amount. You can still use the QR or copy the UPI ID.');
        return;
      }
      // Deliberately do NOT alter any Firebase payment fields or mark the order paid.
      mqb355PayNotice('If your UPI app opens, confirm the recipient and amount before paying. Return here to submit the UTR. Payment stays pending until bank verification.');
    });
  }
  window.mqb29OpenPay=async(uid,key)=>{
    if(!allowedOrderKey(uid,key)||!live.uid||live.uid!==uid||isAdmin())return alert('Open the order from the same customer or guest account used to place it.');
    const o=orderRef(uid,key),p=qrP();
    if(!mqb355PaymentEligible(o,p))
      return alert('The owner has not yet confirmed the final payable amount or enabled the store payment QR. Please wait for confirmation.');
    if(['Requested','Cancelled','Returned','Delivered'].includes(o.status))return alert('This order is not yet eligible for QR payment. Wait for the owner to confirm it.');
    payTarget={uid,key};
    $('mqb29PayOrderInfo').textContent=o.orderId+' · final payable amount confirmed by the store';
    $('mqb29CustomerQr').src=safeInlineImage(p.qrImage);
    $('mqb29PayeeDisplay').textContent=(p.payee||'Receiving account')+' · '+p.upiId;
    $('mqb29PayableDisplay').textContent='₹'+price(o.paymentRequest.amount).toLocaleString('en-IN',{minimumFractionDigits:2,maximumFractionDigits:2});
    $('mqb29ProofAmount').value=price(o.paymentRequest.amount).toFixed(2);
    $('mqb29ProofUtr').value='';$('mqb29ProofImage').value='';$('mqb29ProofStatus').textContent='';
    const link=$('mqb29UpiDeepLink');
    const uri=mqb355UpiIntent(o,p);
    if(link){
      link.setAttribute('href',mqb355Android()?uri:'#');
      link.classList.toggle('hidden',!mqb355Android());
    }
    const help=$('mqb355PayInstructions');
    if(help)help.textContent=mqb355Android()
      ? 'On Android, tap UPI Pay Now, verify the recipient and owner-approved amount in your UPI app, and enter your UPI PIN ONLY inside that app. Return here with the UTR. If the app does not open, use the QR or Copy UPI ID.'
      : 'UPI Pay Now is available on supported Android phones. On this device, scan the QR using a UPI app on another phone, or copy the UPI ID to pay manually. Always check the recipient and exact approved amount.';
    $('mqb29PayModal').classList.remove('hidden');
    try{const exists=(await live.db.ref('paymentSubmissions/'+uid+'/'+key).once('value')).exists();if(exists){setMessage('mqb29ProofStatus','Payment details have already been submitted for this order. Await bank verification by the store.',true);$('mqb29ProofSubmit').disabled=true;}else $('mqb29ProofSubmit').disabled=false;}
    catch(e){setMessage('mqb29ProofStatus','Could not check previous submissions: '+textError(e),true);$('mqb29ProofSubmit').disabled=true;}
  };
  window.mqb29ClosePay=()=>{payTarget=null;$('mqb29PayModal')?.classList.add('hidden');};
  window.mqb29CopyUpi=async()=>{
    const id=qrP().upiId||'';
    try{await navigator.clipboard.writeText(id);setMessage('mqb29ProofStatus','UPI ID copied.');}
    catch{setMessage('mqb29ProofStatus','Copy unavailable on this device. Use the UPI ID displayed below the QR.',true);}
  };
  window.mqb29SubmitProof=async event=>{
    event.preventDefault();const target=payTarget;if(!target||!allowedOrderKey(target.uid,target.key)||!live.uid||live.uid!==target.uid||isAdmin())return;
    const o=orderRef(target.uid,target.key);if(!o||o.paymentStatus==='verified'||!price(o.paymentRequest?.amount))return setMessage('mqb29ProofStatus','Order cannot accept payment proof.',true);
    const utr=String($('mqb29ProofUtr')?.value||'').trim(),reportedAmount=Number($('mqb29ProofAmount')?.value);
    if(!/^[A-Za-z0-9/-]{6,64}$/.test(utr))return setMessage('mqb29ProofStatus','Enter a valid UTR / transaction reference (6–64 letters or digits).',true);
    if(!Number.isFinite(reportedAmount)||reportedAmount<=0||reportedAmount>9999999||Math.round(reportedAmount*100)/100!==reportedAmount)return setMessage('mqb29ProofStatus','Enter the amount that was actually paid.',true);
    const button=$('mqb29ProofSubmit');if(button)button.disabled=true;
    try{
      setMessage('mqb29ProofStatus','Preparing and sending payment details…');
      const file=$('mqb29ProofImage')?.files?.[0];const screenshotData=file?await encodeImage(file,'proof'):'';
      const path='paymentSubmissions/'+target.uid+'/'+target.key;
      const ref=live.db.ref(path),snapshot=await ref.once('value');
      if(snapshot.exists())throw Error('Payment details were already submitted for this order. Contact the store to correct them.');
      // Create-only database security rule ensures customer cannot mark payment verified.
      await ref.set({utr,reportedAmount,screenshotData,submittedAt:firebase.database.ServerValue.TIMESTAMP});
      setMessage('mqb29ProofStatus','✓ Details submitted. Payment remains PENDING until the store checks its receiving bank account.');
      if(button)button.disabled=true;
    }catch(e){setMessage('mqb29ProofStatus','Submission failed: '+textError(e),true);if(button)button.disabled=false;}
  };
  window.mqb29ReviewProof=async(uid,key)=>{
    if(!ensureStoreEditor()||!allowedOrderKey(uid,key))return;
    $('mqb29ReviewModal').classList.remove('hidden');$('mqb29ReviewContent').textContent='Loading customer submission…';
    try{
      const data=(await live.db.ref('paymentSubmissions/'+uid+'/'+key).once('value')).val(),o=orderRef(uid,key);
      const node=$('mqb29ReviewContent');node.replaceChildren();
      if(!data){node.textContent='No payment submission for this order yet.';return;}
      const p=document.createElement('p');p.textContent='Order: '+(o?.orderId||key)+' · UTR: '+String(data.utr||'')+' · Amount claimed: ₹'+price(data.reportedAmount).toFixed(2)+' · Time: '+(data.submittedAt?new Date(data.submittedAt).toLocaleString('en-IN'):'Unknown');node.appendChild(p);
      const imgdata=safeInlineImage(data.screenshotData);
      if(imgdata){const im=document.createElement('img');im.src=imgdata;im.alt='Customer-uploaded payment screenshot — not verified';im.style.cssText='width:100%;max-height:450px;object-fit:contain;border:1px solid #ddd;border-radius:8px;';node.appendChild(im);}
      else{const note=document.createElement('p');note.textContent='No screenshot attached. Customer supplied transaction details only.';node.appendChild(note);}
    }catch(e){$('mqb29ReviewContent').textContent='Cannot load submission: '+textError(e);}
  };
  // Store owner/admin sees QR editor; managers cannot change payment destination.
  const originalAdminSwitchForQr=window.switchAdminTab;
  window.switchAdminTab=tab=>{
    originalAdminSwitchForQr(tab);
    if(tab==='payments'){
      $('mqb29PaymentQrPanel')?.classList.toggle('hidden',!canEditStore());
      window.mqb29RefreshQrAdmin();
    }
  };
  // Guest customers can open QR payments through their private order tracking result.
  const originalTracking=window.trackOrderById;
  window.trackOrderById=()=>{
    originalTracking();const node=$('trackingResultBox'),id=String($('trackInputId')?.value||'').trim().toUpperCase();
    const o=orders.find(x=>String(x.orderId||'').toUpperCase()===id&&x.__uid===live.uid);
    if(!o||!node||o.paymentStatus==='verified'||o.paymentMethod!=='Manual UPI'||!price(o.paymentRequest?.amount)||!safeInlineImage(qrP().qrImage))return;
    const button=document.createElement('button');button.type='button';button.textContent='UPI Pay Now / QR · Submit payment details';
    button.className='bg-emerald-800 text-white p-2 rounded mt-2 w-full font-bold';button.onclick=()=>window.mqb29OpenPay(o.__uid,o.__key);node.appendChild(button);
  };


  // V30 — user-facing order progress, guest continuity notice, address validation.
  // No new Firebase paths, read permissions, or changes to QR verification logic.
  const mqb30Stages=['Requested','Confirmed','Processing','Packed','Shipped','In Transit','Out for Delivery','Delivered'];
  const mqb30ProgressFor=order=>{
    const current=String(order?.status||'Requested');
    const cancelled=/^(Cancelled|Returned)$/i.test(current);
    const normal=cancelled?0:mqb30Stages.indexOf(current);
    const stage=normal<0?0:normal;
    const list=document.createElement('div');list.className='mqb30-tracking';
    const heading=document.createElement('div');heading.className='mqb30-tracking-heading';
    const title=document.createElement('strong');title.textContent='Order progress';heading.appendChild(title);
    const tag=document.createElement('span');tag.className='mqb30-payment-tag';
    tag.textContent=order?.paymentStatus==='verified'?(order.paymentMethod==='Razorpay'?'Razorpay payment verified':'Payment manually verified'):'Payment pending verification';
    heading.appendChild(tag);list.appendChild(heading);
    if(cancelled){
      const notice=document.createElement('p');notice.className='mqb30-cancel-notice';notice.textContent='Order '+current+'. Contact the store for assistance.';list.appendChild(notice);
      return list;
    }
    const ol=document.createElement('ol');ol.className='mqb30-timeline';ol.setAttribute('aria-label','Current order progress');
    mqb30Stages.forEach((name,index)=>{
      const li=document.createElement('li');li.className=index<stage?'mqb30-stage done':index===stage?'mqb30-stage current':'mqb30-stage future';
      if(index===stage)li.setAttribute('aria-current','step');
      const marker=document.createElement('span');marker.className='mqb30-stage-mark';marker.textContent=index<stage?'✓':String(index+1);
      const label=document.createElement('span');label.textContent=name;
      li.append(marker,label);ol.appendChild(li);
    });
    list.appendChild(ol);
    const note=document.createElement('p');note.className='mqb30-stage-note';
    note.textContent=stage<4?'The store will update this order as it is prepared. Delivery is included in item prices; payment status is confirmed separately.':stage<7?'Courier and estimated delivery details appear above when assigned.':'Delivery is marked complete.';
    list.appendChild(note);return list;
  };
  const mqb30PreviousTrack=window.trackOrderById;
  window.trackOrderById=()=>{
    mqb30PreviousTrack();
    const node=$('trackingResultBox');
    const id=String($('trackInputId')?.value||'').trim().toUpperCase();
    const o=orders.find(x=>String(x.orderId||'').toUpperCase()===id && (isAdmin()||x.__uid===live.uid));
    if(!o||!node)return;
    node.querySelector('.mqb30-tracking')?.remove();
    const after=node.querySelector('.mqb29-pay-order');
    const progress=mqb30ProgressFor(o);
    if(after)node.insertBefore(progress,after);else node.appendChild(progress);
    // A customer may reopen their own verified Razorpay receipt later from Order Tracking.
    if(o.paymentMethod==='Razorpay' && o.paymentStatus==='verified' && o.__uid===live.uid && o.__key && !node.querySelector('.mqb41-receipt-link')){
      const link=document.createElement('a');link.className='mqb41-receipt-link inline-block border border-emerald-700 rounded p-2 mt-2 font-bold text-emerald-900';
      link.href='payment-success.html?orderKey='+encodeURIComponent(o.__key);
      link.textContent='View secure Razorpay payment receipt';node.appendChild(link);
    }
  };
  const mqb30PreviousOrders=window.renderCustProfileOrders;
  window.renderCustProfileOrders=()=>{
    mqb30PreviousOrders();
    if(currentUser?.role!=='customer')return;
    const own=orders.filter(o=>o.__uid===live.uid);
    $('custOrderList')?.querySelectorAll('article').forEach((el,i)=>{
      if(own[i]&&!el.querySelector('.mqb30-tracking'))el.appendChild(mqb30ProgressFor(own[i]));
    });
  };
  window.mqb30CopyOrderId=async()=>{
    const raw=String($('successOrderIdDisplay')?.textContent||'');
    const orderId=raw.match(/MQB-REQ-[A-Z0-9-]+/i)?.[0]||'';
    const status=$('mqb30CopyOrderStatus');
    if(!orderId){if(status)status.textContent='Order ID not available.';return;}
    try{
      if(!navigator.clipboard?.writeText)throw Error('Clipboard not available');
      await navigator.clipboard.writeText(orderId);
      if(status)status.textContent='✓ Order ID copied. Keep it for tracking.';
    }catch{
      if(status)status.textContent='Select the order ID above and copy it manually.';
    }
  };
  // Existing email/password login is the supported cross-device path for NEW orders.
  // This does not reassign anonymous orders or bypass Firebase ownership rules.
  window.mqb30SignInFirst=()=>{
    window.closeCheckoutModal?.();
    window.openCustomerAuthModal?.('login');
  };
  // Checkout user data is not silently stored in browser/local storage.
  // Protect human-entered address from GPS overrides; let the user correct PIN.
  const mqb30PreviousPlace=window.handlePlaceOrder;
  window.handlePlaceOrder=async(event)=>{
    const postal=$('chkPostalCode');
    if(postal){postal.value=String(postal.value||'').replace(/\D/g,'').slice(0,6);}
    const house=$('mqb30HouseFlat');
    const street=$('chkAddress');
    if(house?.value.trim() && !street?.value.trim()){
      event.preventDefault();street?.focus();
      const status=$('mqbLocationStatus');if(status)status.textContent='Please enter your street / area / city in addition to the house number.';
      return;
    }
    return mqb30PreviousPlace(event);
  };
  // Reset the copy confirmation only when a new order succeeds.
  const mqb30PreviousCheckout=window.startCheckout;
  window.startCheckout=()=>{
    const copy=$('mqb30CopyOrderStatus');if(copy)copy.textContent='';
    const signIn=$('mqb30SignInFirst');if(signIn)signIn.hidden=currentUser?.role==='customer';
    mqb30PreviousCheckout();
  };
  const mqb30PreviousGps=window.mqbUseCurrentLocation;
  window.mqbUseCurrentLocation=()=>{
    const status=$('mqbLocationStatus');if(status)status.textContent='Locating with your permission. Please keep device Location/GPS enabled. We will fill only available address details.';
    return mqb30PreviousGps();
  };

  // All changes to the catalog, settings, roles and order records must also be
  // enforced by the Firebase Realtime Database Security Rules shipped for review.
  // Client-side hidden controls are not authorization.
})();
