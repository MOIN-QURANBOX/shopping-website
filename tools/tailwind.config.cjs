// From the repository root: npx tailwindcss@3.4.17 -c tools/tailwind.config.cjs -i tools/utilities.css -o css/store-utilities.css --minify
module.exports={
      content: ['./*.html','./js/*.js'], darkMode: 'class',
      theme: {
        extend: {
          colors: {
            brand: {
              cream: '#fbf9f5',
              sand: '#f4efe6',
              surface: '#ffffff',
              gold: '#c5a059',
              goldHover: '#ad8740',
              darkgreen: '#1c3026',
              forest: '#12231c',
              charcoal: '#1f2421',
              muted: '#6b726d',
              border: '#e4ddd3',
              whatsapp: '#25D366'
            }
          },
          fontFamily: {
            serif: ['Cinzel', 'serif'],
            sans: ['"Plus Jakarta Sans"', 'sans-serif'],
            arabic: ['Amiri', 'serif']
          }
        }
      }
    }
