    let selectedRating = 5;
    const ratingTexts = { 1: 'Poor (1/5)', 2: 'Fair (2/5)', 3: 'Good (3/5)', 4: 'Very Good (4/5)', 5: 'Excellent (5/5)' };

    // Star Rating Interactivity
    const stars = document.querySelectorAll('.star');
    const ratingLabel = document.getElementById('ratingLabel');

    function updateStars(val) {
      stars.forEach(star => {
        const starVal = parseInt(star.getAttribute('data-value'));
        if (starVal <= val) {
          star.classList.add('active');
        } else {
          star.classList.remove('active');
        }
      });
      ratingLabel.textContent = ratingTexts[val] || `${val}/5`;
    }

    stars.forEach(star => {
      star.addEventListener('click', () => {
        selectedRating = parseInt(star.getAttribute('data-value'));
        updateStars(selectedRating);
      });
      star.addEventListener('mouseenter', () => {
        const hoverVal = parseInt(star.getAttribute('data-value'));
        updateStars(hoverVal);
      });
    });

    document.getElementById('starRating').addEventListener('mouseleave', () => {
      updateStars(selectedRating);
    });
    updateStars(5);

    // Textarea Character Counter
    const messageInput = document.getElementById('message');
    const charCount = document.getElementById('charCount');
    messageInput.addEventListener('input', () => {
      charCount.textContent = `${messageInput.value.length} / 2000`;
    });

    // Form Submission Handler
    const feedbackForm = document.getElementById('feedbackForm');
    const formCard = document.getElementById('formCard');
    const successCard = document.getElementById('successCard');
    const submitBtn = document.getElementById('submitBtn');
    const btnSpinner = document.getElementById('btnSpinner');
    const btnText = document.getElementById('btnText');
    const errorBanner = document.getElementById('errorBanner');

    feedbackForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      errorBanner.style.display = 'none';

      const message = messageInput.value.trim();
      if (!message) return;

      const category = document.querySelector('input[name="category"]:checked')?.value || 'general';
      const name = document.getElementById('userName').value.trim() || null;
      const email = document.getElementById('userEmail').value.trim() || null;

      // Disable button and show spinner
      submitBtn.disabled = true;
      btnSpinner.style.display = 'inline-block';
      btnText.textContent = 'Submitting...';

      try {
        const response = await fetch('/api/feedback', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            name: name,
            email: email,
            category: category,
            rating: selectedRating,
            message: message,
            user_agent: navigator.userAgent,
            app_version: 'web'
          })
        });

        if (!response.ok) {
          let errMsg = `HTTP ${response.status}`;
          try {
            const errData = await response.json();
            if (errData && errData.error) errMsg = errData.error;
          } catch (_) {}
          throw new Error(errMsg);
        }

        // Show Success Card
        formCard.style.display = 'none';
        successCard.style.display = 'block';

      } catch (err) {
        console.error('Feedback submission error:', err);
        errorBanner.textContent = `Submission failed: ${err.message || 'Please check your connection and try again.'}`;
        errorBanner.style.display = 'block';
      } finally {
        submitBtn.disabled = false;
        btnSpinner.style.display = 'none';
        btnText.textContent = 'Submit Feedback';
      }
    });

    function resetForm() {
      feedbackForm.reset();
      selectedRating = 5;
      updateStars(5);
      charCount.textContent = '0 / 2000';
      successCard.style.display = 'none';
      formCard.style.display = 'block';
    }

const resetFeedbackBtn = document.getElementById("resetFeedbackBtn");
if (resetFeedbackBtn) resetFeedbackBtn.addEventListener("click", resetForm);
